import { useState, useSyncExternalStore } from "react";
import { Button, Input } from "antd";
import {
  conclusions,
  statuses,
  filterLabels,
  type Ticket,
} from "../../services/main2mainBugfix";
import { formatTimezone } from "../../utils/timezone";
import { RowEdits } from "./edits";

function checkLabel(row: Ticket) {
  if (!row.closure_pr) return "";
  if (row.closed_at) return "已合入 " + formatTimezone(row.closed_at);
  if (row.check === "pending") return "待核验";
  return row.check === "unavailable" ? "无法核验，请检查 PR" : "尚未合入";
}

export default function ItemRow({
  row,
  edit,
  open,
}: {
  row: Ticket;
  edit: RowEdits;
  open: () => void;
}) {
  useSyncExternalStore(edit.subscribe, edit.snapshot);
  const [editingArea, setArea] = useState(false);
  const item = { ...edit.current(row), ...edit.draft };
  const number = item.pr_number ? "#" + item.pr_number : "记录 " + item.id;
  const closureDirty =
    "closure_pr" in edit.draft || "archive_scenario" in edit.draft;
  const saveClosure = () =>
    void edit.submit({
      closure_pr: item.closure_pr || "",
      archive_scenario: item.archive_scenario || "",
    });
  const inline = (key: "owner" | "special_owner" | "responsibility_area") => (
    <Input
      size="small"
      aria-label={number + " " + filterLabels[key]}
      maxLength={500}
      placeholder={key === "responsibility_area" ? "多项用分号分隔" : "未指定"}
      autoFocus={key === "responsibility_area"}
      value={item[key] || ""}
      onChange={(e) => edit.stage(row, { [key]: e.target.value })}
      onPressEnter={(e) => {
        if (!e.nativeEvent.isComposing) e.currentTarget.blur();
      }}
      onBlur={(e) => {
        if (key === "responsibility_area") setArea(false);
        if (key in edit.draft) void edit.submit({ [key]: e.target.value });
      }}
    />
  );
  return (
    <tr>
      <td>
        <button className="bf-link" onClick={open}>
          {number}
        </button>
        <code>{item.merge_sha?.slice(0, 10)}</code>
        <small>
          <span className="bf-date">
            {formatTimezone(item.merge_time, "YYYY-MM-DD")}
          </span>{" "}
          {item.merge_time && formatTimezone(item.merge_time, "HH:mm:ss")}
        </small>
      </td>
      <td>
        <strong>{item.pr_title || item.bugfix_summary || "—"}</strong>
        <div className="bf-areas">
          {editingArea ? (
            inline("responsibility_area")
          ) : (
            <button
              aria-label={number + " 责任田 " + item.responsibility_area}
              onClick={() => setArea(true)}
            >
              {("responsibility_area" in edit.draft
                ? [item.responsibility_area || "待确认责任田"]
                : item.areas
              ).map((a) => (
                <span key={a}>{a}</span>
              ))}
            </button>
          )}
        </div>
      </td>
      <td>
        {item.impact_scenario ? (
          <details>
            <summary>{item.impact_scenario}</summary>
          </details>
        ) : (
          "—"
        )}
      </td>
      <td data-label="Ascend 结论">
        <span
          className="bf-tag"
          data-tone={conclusions.indexOf(item.ascend_conclusion || "")}
        >
          {item.ascend_conclusion || "—"}
        </span>
      </td>
      <td data-label="第一责任人">{inline("owner")}</td>
      <td data-label="专项负责人">{inline("special_owner")}</td>
      <td data-label="状态">
        <select
          aria-label={number + " 状态"}
          data-tone={statuses.indexOf(item.status || "")}
          value={item.status || ""}
          onChange={(e) => {
            const change = { status: e.target.value };
            edit.stage(row, change);
            void edit.submit(change);
          }}
        >
          {!item.status && (
            <option value="" disabled>
              请选择
            </option>
          )}
          {statuses.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </td>
      <td data-label="闭环处理">
        <div className="bf-closure">
          {(["closure_pr", "archive_scenario"] as const).map((key, i) => (
            <Input
              key={key}
              size="small"
              maxLength={500}
              aria-label={number + (i ? " 归档场景" : " 闭环 PR")}
              placeholder={i ? "归档场景 / 影响范围" : "PR 链接或编号"}
              value={item[key] || ""}
              onChange={(e) => edit.stage(row, { [key]: e.target.value })}
              onPressEnter={(e) => {
                if (!e.nativeEvent.isComposing && closureDirty) saveClosure();
              }}
            />
          ))}
          <div className="bf-save">
            <Button
              size="small"
              type="primary"
              disabled={edit.conflict || (!closureDirty && !item.closure_pr)}
              onClick={() => {
                if (!closureDirty)
                  edit.stage(row, { closure_pr: item.closure_pr || "" });
                saveClosure();
              }}
            >
              {item.closure_pr && !closureDirty ? "核验" : "保存"}
            </Button>
            <small aria-live="polite">
              {edit.busy
                ? "保存中…"
                : closureDirty
                  ? "未保存"
                  : checkLabel(item)}
            </small>
          </div>
          {edit.error && (
            <div role="alert">
              {edit.error}
              {!edit.conflict && edit.dirty && (
                <Button
                  type="link"
                  size="small"
                  onClick={() => void edit.retry()}
                >
                  重试
                </Button>
              )}
              <Button size="small" type="link" onClick={() => edit.discard()}>
                放弃草稿并刷新
              </Button>
            </div>
          )}
        </div>
      </td>
    </tr>
  );
}
