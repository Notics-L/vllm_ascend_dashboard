"""三方件多源采集解析器。

P0 阶段：从仓库中的 requirements*.txt、pyproject.toml、Dockerfile* 提取
组件名、版本/约束以及来源信息，供三方件快照展示与后续依赖树解析使用。
"""
from __future__ import annotations

import logging
import re
import tomllib
from typing import Any

from packaging.requirements import InvalidRequirement, Requirement

logger = logging.getLogger(__name__)

# 已知组件：包名小写 -> (展示名, 分类, 仓库地址)
KNOWN_COMPONENTS: dict[str, tuple[str, str, str]] = {
    "vllm": ("vLLM", "vllm", "https://github.com/vllm-project/vllm"),
    "vllm-ascend": ("vLLM Ascend", "vllm", "https://github.com/vllm-project/vllm-ascend"),
    "torch": ("torch", "vllm", "https://github.com/pytorch/pytorch"),
    "torch-npu": ("torch-npu", "vllm", "https://github.com/Ascend/pytorch"),
    "torchvision": ("torchvision", "vllm", "https://github.com/pytorch/vision"),
    "torchaudio": ("torchaudio", "vllm", "https://github.com/pytorch/audio"),
    "triton": ("triton", "vllm", "https://github.com/triton-lang/triton"),
    "triton-ascend": ("triton-ascend", "vllm", ""),
    "cann": ("CANN", "core", "https://www.hiascend.com/software/cann"),
    "frameworkptadapter": ("FrameworkPTAdapter", "core", ""),
    "pta": ("FrameworkPTAdapter", "core", ""),
    "ascendc": ("ascendc", "core", ""),
    "mooncake": ("Mooncake", "tool", "https://github.com/kvcache-ai/Mooncake"),
    "memcache-hybrid": ("memcache", "tool", ""),
    "memfabric-hybrid": ("memfabric_hybrid", "tool", ""),
    "aisbench": ("AISBench", "tool", "https://github.com/AISBench/benchmark"),
    "flash-linear-attention-npu": ("生态仓", "ecosystem", ""),
    "flash-attn-npu": ("flash_attn_npu", "tool", ""),
}

# Dockerfile ARG 名称 -> 组件展示名
DOCKERFILE_ARG_COMPONENTS: dict[str, str] = {
    "VLLM_TAG": "vLLM",
    "VLLM_VERSION": "vLLM",
    "FLA_VERSION": "生态仓",
    "FLASH_ATTN_NPU_VERSION": "flash_attn_npu",
    "MOONCAKE_VERSION": "Mooncake",
    "CANN_VERSION": "CANN",
    "PTA_VERSION": "FrameworkPTAdapter",
    "FRAMEWORK_PT_ADAPTER_VERSION": "FrameworkPTAdapter",
    "TORCH_VERSION": "torch",
    "TORCH_NPU_VERSION": "torch-npu",
    "TRITON_ASCEND_VERSION": "triton-ascend",
}

_CATEGORY_ORDER = {
    "vllm": 0,
    "core": 1,
    "tool": 2,
    "ecosystem": 3,
    "image": 4,
    "library": 5,
}

_IMAGE_VERSION_RE = re.compile(r"(\d+(?:\.\d+)*)")


def _category_for(name: str) -> str:
    key = name.lower()
    if key in KNOWN_COMPONENTS:
        return KNOWN_COMPONENTS[key][1]
    lowered = key.replace("_", "-")
    if any(t in lowered for t in ("torch", "vllm", "triton")):
        return "vllm"
    if any(t in lowered for t in ("cann", "ascend", "pta", "adapter")):
        return "core"
    return "library"


def _repo_for(name: str) -> str:
    entry = KNOWN_COMPONENTS.get(name.lower())
    return entry[2] if entry else ""


def _display_name(package_name: str) -> str:
    entry = KNOWN_COMPONENTS.get(package_name.lower())
    return entry[0] if entry else package_name


def _make_item(
    package_name: str,
    *,
    version: str,
    constraint: str | None,
    source_type: str,
    source_file: str,
    source: str,
    display_name: str | None = None,
    category: str | None = None,
) -> dict[str, Any]:
    name = display_name or _display_name(package_name)
    return {
        "component": name,
        "version": version or "unpinned",
        "constraint": constraint or None,
        "category": category or _category_for(package_name),
        "repository_url": _repo_for(package_name),
        "source_type": source_type,
        "source_file": source_file,
        "source": source[:500],
    }


def _requirement_to_item(
    raw: str, source_type: str, source_file: str
) -> dict[str, Any] | None:
    text = raw.strip()
    if not text or text.startswith(("#", "-r", "-c", "--", "-e")):
        return None
    # 去掉 hash 与环境残留
    text = re.split(r"\s+#", text, maxsplit=1)[0].strip()
    if not text or text.startswith(("git+", "http://", "https://", "file:")):
        return None

    exact_version = ""
    constraint = ""
    try:
        req = Requirement(text)
        package_name = req.name
        constraint = str(req.specifier)
        for spec in req.specifier:
            if spec.operator in ("==", "==="):
                exact_version = spec.version
                break
    except InvalidRequirement:
        # 宽松回退：解析 name==version / name>=version 形式
        match = re.match(
            r"^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*(.*)$", text
        )
        if not match:
            return None
        package_name = match.group(1)
        constraint = match.group(2).strip()
        pin = re.match(r"^====?\s*([^,;\s]+)", constraint)
        if pin:
            exact_version = pin.group(1)
    version = exact_version or (constraint or "")
    return _make_item(
        package_name,
        version=version,
        constraint=constraint or None,
        source_type=source_type,
        source_file=source_file,
        source=text,
    )


def parse_requirements(text: str, source_file: str) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for line in text.splitlines():
        item = _requirement_to_item(line, "requirements", source_file)
        if item:
            items.append(item)
    return items


def parse_pyproject(text: str, source_file: str) -> list[dict[str, Any]]:
    try:
        data = tomllib.loads(text)
    except (tomllib.TOMLDecodeError, ValueError) as exc:
        logger.warning("Failed to parse %s: %s", source_file, exc)
        return []

    specs: list[str] = []
    project = data.get("project") or {}
    specs.extend(project.get("dependencies") or [])
    for deps in (project.get("optional-dependencies") or {}).values():
        specs.extend(deps or [])

    poetry = (data.get("tool") or {}).get("poetry") or {}
    for name, value in (poetry.get("dependencies") or {}).items():
        if name.lower() == "python":
            continue
        if isinstance(value, str):
            specs.append(f"{name}{value}" if value and value[0] in "<>=!~" else name)
        elif isinstance(value, dict) and value.get("version"):
            ver = str(value["version"])
            specs.append(f"{name}{ver}" if ver[0] in "<>=!~" else f"{name}=={ver}")

    items: list[dict[str, Any]] = []
    for spec in specs:
        if not isinstance(spec, str):
            continue
        item = _requirement_to_item(spec, "pyproject", source_file)
        if item:
            items.append(item)
    return items


def _logical_lines(text: str) -> list[str]:
    """合并以反斜杠续行的 Dockerfile 逻辑行。"""
    lines: list[str] = []
    buffer = ""
    for raw in text.splitlines():
        stripped = raw.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if stripped.endswith("\\"):
            buffer += stripped[:-1] + " "
            continue
        buffer += stripped
        lines.append(buffer)
        buffer = ""
    if buffer:
        lines.append(buffer)
    return lines


def _extract_from_image(image: str, source_file: str) -> dict[str, Any] | None:
    if not image or "$" in image:
        return None
    lower = image.lower()
    img_name = image.rsplit("/", 1)[-1]
    tag = img_name.split(":", 1)[1] if ":" in img_name else ""
    if "cann" in lower:
        match = _IMAGE_VERSION_RE.search(tag)
        version = match.group(1) if match else tag
        return _make_item(
            "cann",
            version=version or image,
            constraint=None,
            source_type="dockerfile",
            source_file=source_file,
            source=f"FROM {image}",
            display_name="CANN",
            category="core",
        )
    return _make_item(
        "base-image",
        version=image,
        constraint=None,
        source_type="dockerfile",
        source_file=source_file,
        source=f"FROM {image}",
        display_name="Base Image",
        category="image",
    )


def _parse_pip_install(line: str, source_file: str) -> list[dict[str, Any]]:
    if "pip install" not in line:
        return []
    segment = line.split("pip install", 1)[1]
    segment = re.split(r"&&|\|\||;", segment, maxsplit=1)[0]
    tokens = re.findall(r"'([^']*)'|\"([^\"]*)\"|(\S+)", segment)
    items: list[dict[str, Any]] = []
    for single, double, plain in tokens:
        token = (single or double or plain).strip()
        if not token or token.startswith("-") or token in (".", "./"):
            continue
        if "$" in token:
            continue
        if token.startswith(("/", "http://", "https://", "git+")) or token.endswith((".whl", ".tar.gz")):
            continue
        item = _requirement_to_item(token, "dockerfile", source_file)
        if item:
            item["source"] = f"pip install: {token}"[:500]
            items.append(item)
    return items


def parse_dockerfile(text: str, source_file: str) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for line in _logical_lines(text):
        upper = line.upper()
        if upper.startswith("FROM "):
            image = line.split(None, 1)[1].strip()
            image = re.sub(r"^--platform=\S+\s+", "", image)
            item = _extract_from_image(image.split()[0], source_file)
            if item:
                items.append(item)
        elif upper.startswith("ARG "):
            match = re.match(
                r"ARG\s+([A-Za-z0-9_]+)(?:=\s*(?:\"([^\"]*)\"|'([^']*)'|(\S+)))?",
                line,
                re.IGNORECASE,
            )
            if not match:
                continue
            arg_name = match.group(1)
            value = next((g for g in match.groups()[1:] if g is not None), "")
            component = DOCKERFILE_ARG_COMPONENTS.get(arg_name.upper())
            if not component or not value or "$" in value:
                continue
            version = re.sub(r"^v", "", value.strip())
            items.append({
                "component": component,
                "version": version,
                "constraint": None,
                "category": _category_for(component),
                "repository_url": _repo_for(component),
                "source_type": "dockerfile",
                "source_file": source_file,
                "source": f"ARG {arg_name}={value}"[:500],
            })
        else:
            items.extend(_parse_pip_install(line, source_file))
    return items


_SOURCE_PARSERS = {
    "requirements": parse_requirements,
    "pyproject": parse_pyproject,
    "dockerfile": parse_dockerfile,
}


def detect_source_type(path: str) -> str | None:
    basename = path.rsplit("/", 1)[-1]
    if basename.startswith("requirements") and basename.endswith(".txt"):
        return "requirements"
    if basename == "pyproject.toml":
        return "pyproject"
    if basename.startswith("Dockerfile"):
        return "dockerfile"
    return None


def parse_repository_files(files: dict[str, str]) -> list[dict[str, Any]]:
    """解析 {仓库路径: 文件内容}，返回去重后的依赖项列表。"""
    items: list[dict[str, Any]] = []
    seen: set[tuple[str, str, str]] = set()
    for path, content in files.items():
        source_type = detect_source_type(path)
        if not source_type or not content:
            continue
        parser = _SOURCE_PARSERS[source_type]
        try:
            parsed = parser(content, path)
        except Exception as exc:  # 单文件失败不影响其它来源
            logger.warning("Failed to parse %s: %s", path, exc)
            continue
        for item in parsed:
            key = (item["component"], item["version"], item["source_file"])
            if key in seen:
                continue
            seen.add(key)
            items.append(item)
    return items
