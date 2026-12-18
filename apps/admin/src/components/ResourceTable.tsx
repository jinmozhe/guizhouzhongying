import { ProTable, type ProColumns } from "@ant-design/pro-components";
import { Alert } from "antd";
import type { Key, ReactNode } from "react";

import { QueryState } from "./PageFrame";
import { errorMessage } from "@/lib/api/http";
import { formatChinaDateTime, isIsoDateTimeString } from "@/lib/datetime";

type Props<T extends object> = {
  title: string; rows: T[]; columns: ProColumns<T>[];
  rowKey?: string | ((row: T) => Key); loading: boolean; fetching?: boolean; error?: Error | null;
  retry: () => unknown; toolbar?: ReactNode[];
  page?: number; total?: number; onPage?: (page: number) => void;
  selection?: { keys: Key[]; onChange: (keys: Key[], rows: T[]) => void; disabled?: boolean };
};

function readOwnProperty(target: object, key: string | number): unknown {
  return new Map<string, unknown>(Object.entries(target)).get(String(key));
}

function readRecordField(record: object, dataIndex: ProColumns["dataIndex"]): unknown {
  if (typeof dataIndex === "string" || typeof dataIndex === "number") {
    return readOwnProperty(record, dataIndex);
  }
  if (Array.isArray(dataIndex)) {
    let current: unknown = record;
    for (const key of dataIndex) {
      if (current === null || current === undefined || typeof current !== "object") return undefined;
      current = readOwnProperty(current, key);
    }
    return current;
  }
  return undefined;
}

export function ResourceTable<T extends object>({ title, rows, columns, rowKey = "id", loading, fetching, error, retry, toolbar, page, total, onPage, selection }: Props<T>) {
  return <>
    <QueryState loading={loading} error={error ? errorMessage(error) : undefined} onRetry={() => { retry(); }} />
    {!loading && !error && <ProTable<T>
      className="responsive-data-table" rowKey={rowKey} headerTitle={title.endsWith("列表") ? title : `${title}列表`}
      dataSource={rows} search={false} loading={fetching} toolBarRender={() => toolbar ?? []}
      columns={columns.map((column) => ({
        ...column,
        // 对未自定义渲染的 ISO 8601 时间列自动兜底转为中国标准时间，防止新页面漏配。
        ...(column.render || column.dataIndex === undefined || column.valueType
          ? {}
          : {
              render: (dom, record) => {
                const raw = readRecordField(record, column.dataIndex);
                return isIsoDateTimeString(raw) ? formatChinaDateTime(raw) : dom;
              },
            }),
        onHeaderCell: () => ({ style: { whiteSpace: "nowrap", verticalAlign: "middle" } }),
        onCell: () => ({ style: { whiteSpace: "nowrap", verticalAlign: "middle" } }),
      }))}
      scroll={{ x: "max-content" }}
      options={{ reload: () => { retry(); }, density: true, setting: true, fullScreen: true }}
      pagination={onPage ? { current: page, total, pageSize: 20, showSizeChanger: false, onChange: onPage } : false}
      rowSelection={selection ? { selectedRowKeys: selection.keys, onChange: selection.onChange,
        getCheckboxProps: () => ({ disabled: selection.disabled }), preserveSelectedRowKeys: false,
      } : false}
      tableAlertRender={selection ? ({ selectedRowKeys }) => <Alert type="info" title={`已选择 ${selectedRowKeys.length} 项`} /> : false}
      tableAlertOptionRender={false}
    />}
  </>;
}
