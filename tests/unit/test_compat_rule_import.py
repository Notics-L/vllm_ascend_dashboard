"""Unit tests for compatibility rule import (P0-2 step D)."""
import io

from openpyxl import Workbook, load_workbook

from release_management.compat_rule_import import (
    TEMPLATE_COLUMNS,
    build_preview,
    build_template_csv,
    build_template_xlsx,
    parse_import_file,
    row_to_payload,
)


def _csv_bytes(text: str) -> bytes:
    return text.encode("utf-8-sig")


VALID_CSV = """rule_name,left_component,left_constraint,right_component,right_constraint,relation,severity,status,source,source_ref,confidence,effective_from,effective_to,env_python,env_arch,env_os,env_cann,env_device,env_build_variant,notes
torch-triton, torch ,==2.13.0,triton,">=3.2,<3.3",tested_with,warn,draft,manual,,1.0,,,">=3.10,<3.12",aarch64,linux,,npu,"cpu,npu",demo
"""


class TestTemplate:
    def test_template_has_expected_headers_and_bom(self):
        data = build_template_csv()
        assert data.startswith(b"\xef\xbb\xbf")
        text = data.decode("utf-8-sig")
        first_line = text.splitlines()[0]
        for column in TEMPLATE_COLUMNS:
            assert column in first_line


class TestParsing:
    def test_xlsx_template_is_styled_with_chinese_headers(self):
        data = build_template_xlsx()
        wb = load_workbook(io.BytesIO(data))
        ws = wb["配套规则"]
        headers = [cell.value for cell in ws[1]]
        assert headers[0] == "规则名称"
        assert headers[3] == "右组件"
        assert headers[11] == "生效开始时间"
        assert ws["A1"].font.bold is True
        assert "1F4E78" in str(ws["A1"].fill.fgColor.rgb)
        assert ws.freeze_panes == "A2"
        assert ws.column_dimensions["L"].width >= 20
        assert "填写说明" in wb.sheetnames

    def test_xlsx_template_roundtrip(self):
        data = build_template_xlsx()
        rows = parse_import_file(data, "template.xlsx")
        assert len(rows) == 1
        assert rows[0]["rule_name"] == "torch-triton-tested-with"
        assert rows[0]["relation"] == "tested_with"

    def test_parse_csv_and_env(self):
        rows = parse_import_file(_csv_bytes(VALID_CSV), "rules.csv")
        assert len(rows) == 1
        row = rows[0]
        assert row["row"] == 2
        assert row["left_component"] == "torch"
        payload = row_to_payload(row)
        assert payload["env_constraints"]["arch"] == ["aarch64"]
        assert payload["env_constraints"]["build_variant"] == ["cpu", "npu"]
        assert payload["env_constraints"]["python"] == ">=3.10,<3.12"

    def test_parse_xlsx(self):
        wb = Workbook()
        ws = wb.active
        ws.append(TEMPLATE_COLUMNS)
        ws.append([
            "torch-triton", "torch", "==2.13.0", "triton", ">=3.2,<3.3",
            "tested_with", "warn", "draft", "manual", "", 1.0, "", "",
            ">=3.10", "aarch64", "linux", "", "npu", "cpu", "demo",
        ])
        buffer = io.BytesIO()
        wb.save(buffer)
        rows = parse_import_file(buffer.getvalue(), "rules.xlsx")
        assert len(rows) == 1
        assert rows[0]["rule_name"] == "torch-triton"


class TestPreview:
    def test_create_and_errors(self):
        rows = parse_import_file(_csv_bytes(VALID_CSV), "rules.csv")
        preview = build_preview(rows, {}, [])
        assert preview["new_count"] == 1
        assert preview["error_count"] == 0
        assert preview["rows"][0]["action"] == "create"

    def test_existing_rule_marks_update(self):
        rows = parse_import_file(_csv_bytes(VALID_CSV), "rules.csv")

        class Existing:
            id = 7
            rule_name = "torch-triton"

        preview = build_preview(rows, {"torch-triton": Existing()}, [])
        assert preview["existing_count"] == 1
        assert preview["rows"][0]["action"] == "update"
        assert preview["rows"][0]["existing_id"] == 7

    def test_missing_required_field(self):
        csv_text = (
            "rule_name,left_component,right_component,relation\n"
            "broken-rule,,triton,requires\n"
        )
        rows = parse_import_file(_csv_bytes(csv_text), "rules.csv")
        preview = build_preview(rows, {}, [])
        assert preview["error_count"] == 1
        assert "left_component_required" in preview["rows"][0]["errors"]

    def test_duplicate_rule_name_in_file(self):
        csv_text = (
            "rule_name,left_component,right_component,relation\n"
            "dup-rule,torch,triton,requires\n"
            "dup-rule,torch,cann,requires\n"
        )
        rows = parse_import_file(_csv_bytes(csv_text), "rules.csv")
        preview = build_preview(rows, {}, [])
        assert "duplicate_rule_name_in_file" in preview["rows"][1]["errors"]
