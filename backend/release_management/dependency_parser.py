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

from release_management.version_model import parse_version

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
    "python": ("Python", "core", "https://www.python.org"),
}

# 包名别名：统一到 KNOWN_COMPONENTS 的 key
COMPONENT_ALIASES: dict[str, str] = {
    "pytorch": "torch",
    "torch_npu": "torch-npu",
    "torch-npu": "torch-npu",
    "vllm_ascend": "vllm-ascend",
    "vllm-ascend": "vllm-ascend",
    "frameworkptadapter": "frameworkptadapter",
    "framework-pt-adapter": "frameworkptadapter",
    "flash_attn_npu": "flash-attn-npu",
    "flashattnnpu": "flash-attn-npu",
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

_IMAGE_VERSION_RE = re.compile(r"(\d[\w.-]*)")

# CANN 镜像 tag 中的机器型号段，如 ..._20261217171500-910b-ubuntu22.04
_CANN_TAG_MODEL_RE = re.compile(r"-([a-z0-9]+)-(?:ubuntu|openeuler|euler)", re.IGNORECASE)
_CANN_TAG_VER_RE = re.compile(r"^(.*?)-[a-z0-9]+-(?:ubuntu|openeuler|euler)", re.IGNORECASE)
_CANN_MODEL_ALIASES = {
    "910b": "A2",
    "a3": "A3",
    "950": "A5",
    "a5": "A5",
    "310p": "310P",
    "560t": "A3-560T",
}
_CANN_FILE_MODEL = (
    ("dockerfile.310p", "310P"),
    ("dockerfile.a3", "A3"),
    ("dockerfile.a5", "A5"),
    ("dockerfile", "A2"),
)


def cann_device_model(image: str, source_file: str | None = None) -> str | None:
    """从 CANN 镜像 tag 或 Dockerfile 文件名推断机器型号（镜像 tag 优先）。"""
    match = _CANN_TAG_MODEL_RE.search(image or "")
    if match:
        token = match.group(1).lower()
        # 排除 ubuntu 版本等非型号段
        if token not in {"ubuntu", "py"}:
            return _CANN_MODEL_ALIASES.get(token, token.upper())
    name = (source_file or "").rsplit("/", 1)[-1].lower()
    for prefix, model in _CANN_FILE_MODEL:
        if name.startswith(prefix):
            return model
    return None


def _known_key(name: str) -> str:
    key = (name or "").strip().lower()
    return COMPONENT_ALIASES.get(key, key)


def canonical_component(name: str) -> tuple[str, str, str]:
    """返回 (展示名, 分类, 仓库地址)，未识别组件保持原包名。"""
    raw = (name or "").strip()
    entry = KNOWN_COMPONENTS.get(_known_key(raw))
    if entry:
        return entry
    return raw, _category_for(raw), ""


def _category_for(name: str) -> str:
    key = _known_key(name)
    if key in KNOWN_COMPONENTS:
        return KNOWN_COMPONENTS[key][1]
    lowered = key.replace("_", "-")
    if any(t in lowered for t in ("torch", "vllm", "triton")):
        return "vllm"
    if any(t in lowered for t in ("cann", "ascend", "pta", "adapter")):
        return "core"
    return "library"


def _repo_for(name: str) -> str:
    entry = KNOWN_COMPONENTS.get(_known_key(name))
    return entry[2] if entry else ""


def _display_name(package_name: str) -> str:
    entry = KNOWN_COMPONENTS.get(_known_key(package_name))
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
    line_no: int | None = None,
    is_pinned: bool | None = None,
    device_model: str | None = None,
) -> dict[str, Any]:
    canonical_name, canonical_category, canonical_repo = canonical_component(package_name)
    if display_name:
        canonical_name = display_name
    if category:
        canonical_category = category
    ref = parse_version(version, constraint=constraint, is_pinned=is_pinned)
    item = {
        "component": canonical_name,
        "version": version or "unpinned",
        "constraint": constraint or None,
        "category": canonical_category,
        "repository_url": canonical_repo,
        "source_type": source_type,
        "source_file": source_file,
        "source": source[:500],
        "line_no": line_no,
    }
    if device_model:
        item["device_model"] = device_model
    item.update(ref.to_dict())
    return item


def _requirement_to_item(
    raw: str,
    source_type: str,
    source_file: str,
    line_no: int | None = None,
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
        line_no=line_no,
        is_pinned=bool(exact_version),
    )


def parse_requirements(
    text: str, source_file: str, source_type: str = "requirements"
) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for line_no, line in enumerate(text.splitlines(), start=1):
        item = _requirement_to_item(line, source_type, source_file, line_no=line_no)
        if item:
            items.append(item)
    return items


def parse_constraints(text: str, source_file: str) -> list[dict[str, Any]]:
    return parse_requirements(text, source_file, source_type="constraint")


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
        item = _requirement_to_item(
            spec,
            "pyproject",
            source_file,
            line_no=_find_line_no(text, spec),
        )
        if item:
            items.append(item)
    return items


def _find_line_no(text: str, needle: str) -> int | None:
    """在原文中定位依赖字符串所在行，失败时返回 None。"""
    if not needle:
        return None
    for line_no, line in enumerate(text.splitlines(), start=1):
        if needle in line:
            return line_no
    package = re.split(r"[<>=!~\[;\s]", needle, maxsplit=1)[0]
    if package:
        for line_no, line in enumerate(text.splitlines(), start=1):
            if re.search(rf"\b{re.escape(package)}\b", line):
                return line_no
    return None


def _logical_lines(text: str) -> list[tuple[int, str]]:
    """合并以反斜杠续行的 Dockerfile 逻辑行，保留起始物理行号。"""
    lines: list[tuple[int, str]] = []
    buffer = ""
    start = 0
    for line_no, raw in enumerate(text.splitlines(), start=1):
        stripped = raw.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if not buffer:
            start = line_no
        if stripped.endswith("\\"):
            buffer += stripped[:-1] + " "
            continue
        buffer += stripped
        lines.append((start, buffer))
        buffer = ""
    if buffer:
        lines.append((start, buffer))
    return lines


def _extract_from_image(
    image: str, source_file: str, line_no: int | None = None
) -> dict[str, Any] | None:
    if not image or "$" in image:
        return None
    lower = image.lower()
    img_name = image.rsplit("/", 1)[-1]
    tag = img_name.split(":", 1)[1] if ":" in img_name else ""
    if "cann" in lower:
        device_model = cann_device_model(image, source_file)
        ver_source = tag
        stripped = _CANN_TAG_VER_RE.match(tag)
        if stripped:
            ver_source = stripped.group(1)
        match = _IMAGE_VERSION_RE.search(ver_source)
        version = match.group(1) if match else ver_source
        return _make_item(
            "cann",
            version=version or image,
            constraint=None,
            source_type="dockerfile",
            source_file=source_file,
            source=f"FROM {image}",
            display_name="CANN",
            category="core",
            line_no=line_no,
            device_model=device_model,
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
        line_no=line_no,
    )


def _parse_pip_install(
    line: str, source_file: str, line_no: int | None = None
) -> list[dict[str, Any]]:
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
        item = _requirement_to_item(
            token, "dockerfile", source_file, line_no=line_no
        )
        if item:
            item["source"] = f"pip install: {token}"[:500]
            items.append(item)
    return items


def parse_dockerfile(text: str, source_file: str) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for line_no, line in _logical_lines(text):
        upper = line.upper()
        if upper.startswith("FROM "):
            image = line.split(None, 1)[1].strip()
            image = re.sub(r"^--platform=\S+\s+", "", image)
            item = _extract_from_image(image.split()[0], source_file, line_no)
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
            items.append(_make_item(
                component,
                version=version,
                constraint=None,
                source_type="dockerfile",
                source_file=source_file,
                source=f"ARG {arg_name}={value}",
                line_no=line_no,
            ))
        else:
            items.extend(_parse_pip_install(line, source_file, line_no))
    return items


def parse_lockfile(text: str, source_file: str) -> list[dict[str, Any]]:
    """解析 uv.lock / poetry.lock 的 [[package]] 条目。"""
    try:
        data = tomllib.loads(text)
    except (tomllib.TOMLDecodeError, ValueError) as exc:
        logger.warning("Failed to parse %s: %s", source_file, exc)
        return []

    packages = data.get("package") or []
    if not isinstance(packages, list):
        return []

    items: list[dict[str, Any]] = []
    for pkg in packages:
        if not isinstance(pkg, dict):
            continue
        name = pkg.get("name")
        version = pkg.get("version")
        if not name or not version:
            continue
        items.append(_make_item(
            str(name),
            version=str(version),
            constraint=None,
            source_type="lockfile",
            source_file=source_file,
            source=f'{name} = "{version}"',
            is_pinned=True,
        ))
    return items


def _edge(
    parent_name: str,
    parent_version: str | None,
    child_name: str,
    specifier: str | None,
    marker: str | None,
    source_file: str,
) -> dict[str, Any] | None:
    child = str(child_name or "").strip()
    parent = str(parent_name or "").strip()
    if not child or not parent:
        return None
    return {
        "parent_name": parent[:255],
        "parent_version": (str(parent_version or "") or None),
        "child_name": child[:255],
        "child_specifier": (str(specifier or "").strip() or None),
        "marker": (str(marker or "").strip() or None),
        "source_type": "lockfile",
        "source_file": source_file,
        "confidence": 0.95,
    }


def _requirement_edge(
    parent_name: str,
    parent_version: str | None,
    raw: str | dict[str, Any],
    source_file: str,
) -> list[dict[str, Any]]:
    if isinstance(raw, str):
        try:
            req = Requirement(raw)
        except InvalidRequirement:
            return []
        edge = _edge(
            parent_name,
            parent_version,
            req.name,
            str(req.specifier) or None,
            str(req.marker) if req.marker else None,
            source_file,
        )
        return [edge] if edge else []
    if not isinstance(raw, dict):
        return []
    child = raw.get("name")
    if not child:
        return []
    edge = _edge(
        parent_name,
        parent_version,
        str(child),
        raw.get("specifier"),
        raw.get("marker"),
        source_file,
    )
    return [edge] if edge else []


def _poetry_dependency_edges(
    parent_name: str,
    parent_version: str | None,
    dependencies: dict[str, Any],
    source_file: str,
) -> list[dict[str, Any]]:
    edges: list[dict[str, Any]] = []
    for child, value in dependencies.items():
        entries = value if isinstance(value, list) else [value]
        for entry in entries:
            if isinstance(entry, str):
                specifier = "" if entry.strip() in ("*", "") else entry.strip()
                marker = None
            elif isinstance(entry, dict):
                specifier = str(entry.get("version") or "")
                if specifier.strip() == "*":
                    specifier = ""
                marker = entry.get("markers")
            else:
                continue
            edge = _edge(
                parent_name,
                parent_version,
                str(child),
                specifier or None,
                str(marker) if marker else None,
                source_file,
            )
            if edge:
                edges.append(edge)
    return edges


def parse_lockfile_edges(text: str, source_file: str) -> list[dict[str, Any]]:
    """解析 uv.lock / poetry.lock 的父子依赖约束边。"""
    try:
        data = tomllib.loads(text)
    except (tomllib.TOMLDecodeError, ValueError) as exc:
        logger.warning("Failed to parse lock edges %s: %s", source_file, exc)
        return []

    packages = data.get("package") or []
    if not isinstance(packages, list):
        return []

    edges: list[dict[str, Any]] = []
    for pkg in packages:
        if not isinstance(pkg, dict):
            continue
        parent_name = pkg.get("name")
        parent_version = pkg.get("version")
        if not parent_name:
            continue

        metadata = pkg.get("metadata")
        requires_dist = metadata.get("requires-dist") if isinstance(metadata, dict) else None
        if requires_dist:
            for raw in requires_dist:
                edges.extend(_requirement_edge(
                    str(parent_name), str(parent_version or "") or None,
                    raw, source_file,
                ))
            continue

        dependencies = pkg.get("dependencies")
        if isinstance(dependencies, dict):
            edges.extend(_poetry_dependency_edges(
                str(parent_name), str(parent_version or "") or None,
                dependencies, source_file,
            ))
        elif isinstance(dependencies, list):
            for raw in dependencies:
                edges.extend(_requirement_edge(
                    str(parent_name), str(parent_version or "") or None,
                    raw, source_file,
                ))

    deduped: list[dict[str, Any]] = []
    seen: set[tuple[str, str, str | None, str | None]] = set()
    for edge in edges:
        key = (
            edge["parent_name"],
            edge["child_name"],
            edge["child_specifier"],
            edge["marker"],
        )
        if key in seen:
            continue
        seen.add(key)
        deduped.append(edge)
    return deduped


def parse_repository_dependency_edges(files: dict[str, str]) -> list[dict[str, Any]]:
    """从仓库文件集合中提取锁文件依赖边。"""
    edges: list[dict[str, Any]] = []
    for path, content in files.items():
        if not content or detect_source_type(path) != "lockfile":
            continue
        edges.extend(parse_lockfile_edges(content, path))
    return edges


_SOURCE_PARSERS = {
    "requirements": parse_requirements,
    "constraint": parse_constraints,
    "lockfile": parse_lockfile,
    "pyproject": parse_pyproject,
    "dockerfile": parse_dockerfile,
}


def detect_source_type(path: str) -> str | None:
    basename = path.rsplit("/", 1)[-1]
    if basename.startswith("constraints") and basename.endswith(".txt"):
        return "constraint"
    if basename in ("uv.lock", "poetry.lock", "requirements.lock") or basename.endswith(".lock"):
        return "lockfile"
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


def extract_python_version_constraints(
    files: dict[str, str],
) -> list[dict[str, Any]]:
    """提取 pyproject 与 build.sh 中的 Python 版本声明/校验范围。"""
    entries: list[dict[str, Any]] = []
    seen: set[tuple[str, str, str]] = set()
    for path, content in files.items():
        basename = path.rsplit("/", 1)[-1]
        if basename == "pyproject.toml" and content:
            try:
                data = tomllib.loads(content)
            except (tomllib.TOMLDecodeError, ValueError):
                continue
            project = data.get("project") or {}
            constraint = project.get("requires-python")
            if not constraint:
                poetry = (data.get("tool") or {}).get("poetry") or {}
                constraint = (poetry.get("dependencies") or {}).get("python")
            if constraint:
                key = ("pyproject", path, str(constraint))
                if key not in seen:
                    seen.add(key)
                    entries.append({
                        "source_type": "pyproject",
                        "source_file": path,
                        "constraint": str(constraint),
                    })
        elif (
            basename == "build.sh"
            or (basename.endswith(".sh") and "build" in basename.lower())
        ) and content:
            for line in content.splitlines():
                if "python" not in line.lower():
                    continue
                for match in re.finditer(
                    r'(?:PYTHON_VERSION|PYTHON_VER|python_version)\s*=\s*["\']?(\d+\.\d+(?:\.\d+)?)',
                    line,
                    re.I,
                ):
                    constraint = f"=={match.group(1)}"
                    key = ("build_sh", path, constraint)
                    if key not in seen:
                        seen.add(key)
                        entries.append({
                            "source_type": "build_sh",
                            "source_file": path,
                            "constraint": constraint,
                        })
                for match in re.finditer(
                    r'python[^\n]{0,30}?(==|!=|>=|<=|>|<)\s*["\']?(\d+\.\d+(?:\.\d+)?)',
                    line,
                    re.I,
                ):
                    constraint = f"{match.group(1)}{match.group(2)}"
                    key = ("build_sh", path, constraint)
                    if key not in seen:
                        seen.add(key)
                        entries.append({
                            "source_type": "build_sh",
                            "source_file": path,
                            "constraint": constraint,
                        })
    return entries
