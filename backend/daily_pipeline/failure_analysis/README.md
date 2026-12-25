# Daily failure analysis

This backend module analyzes one GitHub Actions failure. DeepSeek Harness runs the model and tool loop. The Daily module owns the classification and localization instructions, the two read-only CI evidence tools, and the typed results. The CLI and Python methods work independently of the web UI, the database, and the Daily scheduler.

## Dashboard integration

Configure the provider, protocol, base URL, model, output budget and API key under Daily 流水线 → 配置 → 分析模型. The backend generates the llm-pi-ai profile patch from these settings and encrypts the API key in Daily configuration. Enabling automatic analysis queues newly collected failures in the same transaction that creates the failure. Existing failures can be analyzed on demand.

The Daily scheduler processes queued analysis and follow-up turns. The worker loads the closest previous successful Job matching the case, repository, branch, hardware and version when available. Dashboard evidence tools read GitHub through the audited Daily client. Classification, candidate PRs, evidence, conversation, model and tool event timestamps are stored per failure in `daily_pipeline_analysis_turns`. The executor can read them under 处理进展 → Agent 分析建议 and use the existing manual processing form. Advisory requests do not update workflow nodes, change the case category, or act on PRs.

## Python interface

From `backend/`, import the public models and the Agent from `daily_pipeline.failure_analysis`.

```python
from pathlib import Path

from daily_pipeline.failure_analysis import AnalysisRequest, DailyFailureAgent, HarnessOptions

agent = DailyFailureAgent(HarnessOptions(harness_home=Path("daily-harness-home")))
request = AnalysisRequest(
    failure_url="https://github.com/OWNER/REPO/actions/runs/123/job/456",
    case_name="cpu-0 card-(part 1-1)",
    success_url="https://github.com/OWNER/REPO/actions/runs/100/job/400",
)
classification = agent.classify(request)
if classification.category == "code":
    localization = agent.locate(request, classification)
```

| Method | Result |
| --- | --- |
| `classify(request) -> Classification` | Identifies the failed Job and returns `code`, `version_compatibility`, `environment`, or `insufficient_evidence`, plus evidence and missing information. |
| `locate(request, classification) -> Localization` | Accepts a code classification for the same failure. Returns tested commit comparisons when available, candidate PRs, and evidence. |
| `analyze(request) -> Analysis` | Runs classification, then localization for code failures. Retains a valid classification if the second stage fails. |

`case_name` and `success_url` are optional. The synchronous methods are intended for a CLI or a background worker. Inputs and outputs are Pydantic models. Use `model_dump(mode="json")` to persist or transmit a result. `ValidationError` indicates invalid input. `AnalysisError` indicates a runtime failure or invalid analysis output. Evidence shortages are normal results.

Each candidate links the observed failure in the Job log to a specific change in the PR diff. The Agent checks which behavior changed relative to the previous revision. When a comparable successful Job is supplied, it uses the tested checkout interval. If only the test's origin or merge timing is known, localization returns an empty candidate list and reports the missing evidence.

## Tools

| Tool | Source and behavior |
| --- | --- |
| `get_daily_job_context` | Selects an exact failed Job or a unique failed Job matching the case name. Reads the requested attempt when specified. Returns the selected Job, runner labels, steps, and workflow SHA, or the candidates and reason when selection is ambiguous. |
| `search_daily_job_log` | Reads or searches the selected Job's log with numbered lines and paging. Each analysis caches logs up to 8 MiB per Job. Responses indicate truncation. |
| `list_daily_run_artifacts` | Lists GitHub Actions artifacts for the failed or baseline Run, prioritizing artifacts matching the case name. |
| `read_daily_artifact` | Lists files or reads/searches text logs inside an allowed Run artifact zip, automatically expanding nested `.tar.gz`/`.tgz`/`.tar`/`.zip` archives and `.gz` log files (such as `ascend-logs.tar.gz` -> `node_0_external_dp_logs.tar.gz` -> `rank-0.log`). |
| Repository and document tools | Available through the Harness `sdk` profile and the read-only GitHub MCP Server when configured. Repository comparisons and PR diffs support localization. |

The Daily tools take the failure and baseline links from the validated request. `target: success` selects the optional baseline.

## Run and verify

1. Install the isolated dependencies in a Python environment.

   ```sh
   python -m pip install -r backend/daily_pipeline/failure_analysis/requirements.txt
   ```

2. Set `DEEPSEEK_API_KEY` for the default route. To use another route, configure the Harness `sdk` profile or pass `--harness-patch`, then use `--provider` and `--model`.
3. Set `GITHUB_PERSONAL_ACCESS_TOKEN` with read access to Actions logs and the repositories you will analyze, or provide `HarnessOptions.github_token` from Python. Installing [GitHub MCP Server](https://github.com/github/github-mcp-server/releases) on `PATH` adds its read-only repository and PR tools. The Daily tools also support publicly accessible data without a token.

Run the following command from the repository root.

```sh
python -m backend.daily_pipeline.failure_analysis.analyze "https://github.com/OWNER/REPO/actions/runs/123/job/456" --harness-home /path/to/daily-harness
```

Use a dedicated Harness home. Pass `--case-name` to identify a matrix Job when starting from a Run link and `--success-url` to give localization a baseline. Use a trusted `--workspace` for a local checkout or a prepared log named `job-456.log`. The Daily tool verifies the Job in GitHub before choosing that file.

The CLI streams tool names, call IDs, argument previews, and result previews to stderr as the Python SDK receives them. It also reports the classification, PR localization progress and candidate links or errors on stderr. The final JSON stays on stdout. Python callers can subscribe with `HarnessOptions(tool_trace=..., stage_trace=...)`.

From `backend/`, run `uv run pytest -o addopts= ../tests/unit/test_daily_failure_agent.py ../tests/unit/test_daily_failure_tools.py`. These tests exercise the Agent contract and evidence tools without model or GitHub credentials. For a live acceptance test, run the CLI with an actual failure and check that the classification cites the failed step, and that any candidate PR is traceable to its diff.
