from types import SimpleNamespace

from api.v1.ci import _nightly_export_model_fo, _serialize_nightly_test_case_export


def test_nightly_test_case_export_matches_import_shape():
    record = SimpleNamespace(
        id=99,
        source_branch="releases/v0.26.0rc",
        hardware="A3",
        section="single_node",
        node_size=1,
        job_name="qwen",
        test_model="Qwen3-32B.yaml",
        runner_os="linux-aarch64-a3-1",
        run_on_recipe=True,
        model_fo="张三",
        pl="李四",
        created_at="not-exported",
        updated_at="not-exported",
    )

    assert _serialize_nightly_test_case_export(record) == {
        "source_branch": "releases/v0.26.0rc",
        "hardware": "A3",
        "section": "single_node",
        "node_size": 1,
        "job_name": "qwen",
        "test_model": "Qwen3-32B.yaml",
        "runner_os": "linux-aarch64-a3-1",
        "run_on_recipe": True,
        "model_fo": "张三",
        "pl": "李四",
    }


def test_export_fo_lookup_falls_back_to_normalized_model_mapping():
    snapshot = SimpleNamespace(
        model_fo="",
        test_model="configs/DeepSeek_V31_Terminus_w4a8_w8a8_A5.yaml",
    )
    mapping = {"deepseek_v31_terminus_w4a8_w8a8_a5.yaml": "FO-Owner"}

    assert _nightly_export_model_fo(snapshot, mapping) == "FO-Owner"
