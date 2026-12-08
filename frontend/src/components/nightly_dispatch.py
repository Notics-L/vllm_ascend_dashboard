# -*- coding: utf-8 -*-
"""Trigger vllm-ascend nightly test workflows via GitHub API."""
import sys

REPO = "vllm-project/vllm-ascend"
WORKFLOWS = [
    "schedule_nightly_test_a2.yaml",
    "schedule_nightly_test_a3.yaml",
    "schedule_nightly_test_310p.yaml",
    "schedule_nightly_test_a3_560t.yaml",
    "schedule_nightly_test_a5.yaml",
]


def trigger_workflow(workflow_filename, context):
    response = context.dispatch_workflow(
        REPO,
        workflow_filename,
        ref="main",
        inputs={
            "vllm_ascend_branch": "main",
            "test_cases": "all",
            "skip_build_image": "true",
            "drain_pr_runs": True,
            "image_repo_suffix": "-presmoke",
        },
    )
    response.raise_for_status()
    return response


def handler(event, context):
    for workflow in WORKFLOWS:
        try:
            print(f"Dispatching {workflow}...")
            trigger_workflow(workflow, context)
            print(f"  {workflow}: dispatched successfully")
        except Exception as exc:
            print(f"  {workflow}: failed - {exc}", file=sys.stderr)
    print("Done.")
