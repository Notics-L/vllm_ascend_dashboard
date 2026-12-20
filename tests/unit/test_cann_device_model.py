"""CANN 机器型号解析测试（体验整改 2）。"""
from release_management.dependency_parser import cann_device_model, parse_dockerfile

CANN_BASE = "swr.cn-north-12.myhuaweicloud.com/atlas_inference/cann:9.3.0_20261217171500-{model}-ubuntu22.04-py3.12"


class TestCannDeviceModel:
    def test_tag_models_are_mapped(self):
        assert cann_device_model(CANN_BASE.format(model="910b")) == "A2"
        assert cann_device_model(CANN_BASE.format(model="a3")) == "A3"
        assert cann_device_model(CANN_BASE.format(model="950")) == "A5"
        assert cann_device_model(CANN_BASE.format(model="310p")) == "310P"

    def test_unknown_tag_token_kept(self):
        assert cann_device_model(CANN_BASE.format(model="560t")) == "A3-560T"
        assert cann_device_model(CANN_BASE.format(model="999x")) == "999X"

    def test_dockerfile_name_fallback(self):
        assert cann_device_model("cann:9.3.0", "Dockerfile.a3") == "A3"
        assert cann_device_model("cann:9.3.0", "Dockerfile.a5") == "A5"
        assert cann_device_model("cann:9.3.0", "Dockerfile.310p") == "310P"
        assert cann_device_model("cann:9.3.0", "Dockerfile") == "A2"
        assert cann_device_model("cann:9.3.0", "requirements.txt") is None

    def test_openeuler_tags_are_supported(self):
        tag = "swr.cn-north-12.myhuaweicloud.com/atlas_inference/cann:9.3.0_20261217171500-a3-openeuler24.03-py3.12"
        assert cann_device_model(tag) == "A3"
        items = parse_dockerfile(f"FROM {tag}\n", "Dockerfile.a3.openEuler")
        cann = [i for i in items if i.get("component") == "CANN"][0]
        assert cann["device_model"] == "A3"
        assert cann["version"] == "9.3.0_20261217171500"

    def test_parse_dockerfile_sets_device_model(self):
        images = {
            "910b": "A2",
            "a3": "A3",
            "950": "A5",
            "310p": "310P",
        }
        for token, expected in images.items():
            text = f"FROM {CANN_BASE.format(model=token)}\n"
            items = parse_dockerfile(text, f"Dockerfile.{token}")
            cann = [i for i in items if i.get("component") == "CANN"]
            assert len(cann) == 1, (token, items)
            assert cann[0]["device_model"] == expected
