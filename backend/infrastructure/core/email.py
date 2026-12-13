"""
SMTP 邮件发送工具（异步）

支持两种 TLS 模式：
- Port 465: 隐式 TLS (SMTPS)，连接即加密
- Port 587: 显式 STARTTLS，先明文连接再升级加密

SMTP 配置统一存储在 ProjectDashboardConfig 表，config_key='smtp_config'。
通过 get_smtp_config(db) 获取，供每日报告和告警规则共用。

支持 CID 内嵌图片：传入 images={cid_name: png_bytes}，邮件结构自动切换为
multipart/related，HTML 中可通过 <img src="cid:xxx"> 引用。
"""
import html as html_lib
import logging
import re
from email.mime.image import MIMEImage
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText

import aiosmtplib
from sqlalchemy import select

from infrastructure.persistence.models import ProjectDashboardConfig

logger = logging.getLogger(__name__)

SMTP_CONFIG_KEY = "smtp_config"

DEFAULT_SMTP_CONFIG = {
    "smtp_host": "",
    "smtp_port": 587,
    "smtp_username": "",
    "smtp_password": "",
    "smtp_use_tls": True,
    "from_email": "",
}


async def get_smtp_config(db) -> dict:
    """从数据库读取 SMTP 配置（供每日报告和告警规则共用）"""
    stmt = select(ProjectDashboardConfig).where(ProjectDashboardConfig.config_key == SMTP_CONFIG_KEY)
    result = await db.execute(stmt)
    row = result.scalar_one_or_none()
    return dict(row.config_value) if (row and row.config_value) else dict(DEFAULT_SMTP_CONFIG)


def _html_to_text(html_content: str) -> str:
    """将 HTML 粗略降级为纯文本，作为邮件的 text/plain 备用正文。

    邮件客户端在禁用 HTML 或渲染失败时会回退到该纯文本，避免只看到空白/乱码。
    """
    text = re.sub(r"(?is)<(script|style|head)[^>]*>.*?</\1>", "", html_content)
    text = re.sub(r"(?i)<br\s*/?>", "\n", text)
    text = re.sub(r"(?i)</(p|div|tr|h[1-6]|li)>", "\n", text)
    text = re.sub(r"(?i)</t[dh]>", "  ", text)
    text = re.sub(r"<[^>]+>", "", text)
    text = html_lib.unescape(text)
    lines = [re.sub(r"[ \t]+", " ", line).strip() for line in text.splitlines()]
    return "\n".join(line for line in lines if line)


async def send_email(
    subject: str,
    html_content: str,
    recipients: list[str],
    cc_recipients: list[str] | None = None,
    smtp_host: str = "",
    smtp_port: int = 587,
    smtp_username: str = "",
    smtp_password: str = "",
    smtp_use_tls: bool = True,
    from_email: str = "",
    images: dict[str, bytes] | None = None,
    text_content: str | None = None,
) -> dict:
    """发送 HTML 邮件，可选附带 CID 内嵌图片与纯文本备用正文。

    Args:
        images: {cid_name: png_bytes}，HTML 中通过 <img src="cid:cid_name"> 引用。
                为空时使用传统的 multipart/alternative 结构。
        text_content: 纯文本备用正文；未提供时由 HTML 自动降级生成。
    """
    if not smtp_host:
        return {"success": False, "error": "SMTP_HOST not configured"}

    if not recipients:
        return {"success": False, "error": "No recipients configured"}

    plain_text = text_content if text_content is not None else _html_to_text(html_content)

    if images:
        # multipart/related：HTML 正文 + 内嵌图片（CID 引用）
        msg = MIMEMultipart("related")
        alt_block = MIMEMultipart("alternative")
        alt_block.attach(MIMEText(plain_text, "plain", "utf-8"))
        alt_block.attach(MIMEText(html_content, "html", "utf-8"))
        msg.attach(alt_block)

        for cid, png_bytes in images.items():
            img = MIMEImage(png_bytes, _subtype="png")
            img.add_header("Content-ID", f"<{cid}>")
            img.add_header("Content-Disposition", "inline", filename=f"{cid}.png")
            msg.attach(img)
    else:
        # 无图片时保持传统 multipart/alternative 结构，向后兼容
        msg = MIMEMultipart("alternative")
        msg.attach(MIMEText(plain_text, "plain", "utf-8"))
        msg.attach(MIMEText(html_content, "html", "utf-8"))

    # 部分 SMTP 服务会接受没有有效发件人的邮件但随后静默丢弃，
    # 未单独配置 from_email 时回退到登录账号，避免“提示成功但收不到”。
    resolved_from = (from_email or smtp_username or "").strip()
    if not resolved_from:
        return {"success": False, "error": "发件人邮箱未配置"}
    if "@" not in resolved_from:
        return {"success": False, "error": f"发件人邮箱格式无效: {resolved_from}"}

    msg["Subject"] = subject
    msg["From"] = resolved_from
    msg["To"] = ", ".join(recipients)
    if cc_recipients:
        msg["Cc"] = ", ".join(cc_recipients)

    all_recipients = recipients + (cc_recipients or [])

    use_implicit_tls = smtp_use_tls and smtp_port == 465
    use_starttls = smtp_use_tls and smtp_port != 465

    try:
        smtp_client = aiosmtplib.SMTP(
            hostname=smtp_host,
            port=smtp_port,
            use_tls=use_implicit_tls,
        )

        await smtp_client.connect()

        if use_starttls:
            await smtp_client.starttls(validate_certs=False)

        await smtp_client.login(smtp_username, smtp_password)
        send_result = await smtp_client.send_message(msg)
        await smtp_client.quit()

        # aiosmtplib >= 5.0 的 send_message 返回 (refused_recipients, response)，
        # 旧版本直接返回 refused 字典；两种形态都兼容。
        refused = send_result[0] if isinstance(send_result, tuple) else send_result

        if refused:
            # send_message 返回被拒收的收件人 {地址: (code, message)}。
            # 部分收件人被拒时协议不会抛异常，忽略会误报“发送成功”。
            detail = "; ".join(f"{addr}: {info}" for addr, info in refused.items())
            logger.warning(f"Email partially refused by SMTP: {detail}")
            return {"success": False, "error": f"SMTP 拒收收件人: {detail}"}

        logger.info(f"Email sent successfully to {all_recipients}")
        return {"success": True, "error": None}

    except Exception as e:
        logger.error(f"Failed to send email: {e}", exc_info=True)
        return {"success": False, "error": str(e)}
