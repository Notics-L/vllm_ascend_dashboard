"""Standalone DeepSeek Harness (DSH) runtime and MCP tools for CI/Nightly failure analysis.

Completely decoupled from ``daily_pipeline`` (independent config, harness home,
environment variables, GitHub credentials, and read-only MCP tool server).
"""

from failure_analysis.dsh.analyzer import (
    CIStructuredAnalysis,
    build_ci_dsh_prompt,
    build_storage_payload,
    category_to_zh,
    parse_ci_dsh_output,
)
from failure_analysis.dsh.runtime import (
    CIAnalysisContext,
    CIHarnessError,
    CIHarnessOptions,
    run_ci_dsh_session,
)

__all__ = [
    "CIAnalysisContext",
    "CIHarnessError",
    "CIHarnessOptions",
    "CIStructuredAnalysis",
    "build_ci_dsh_prompt",
    "build_storage_payload",
    "category_to_zh",
    "parse_ci_dsh_output",
    "run_ci_dsh_session",
]
