import { Divider, Drawer, Space, Typography } from 'antd'
import type { AnalysisRow } from '../../../services/dailyAnalysis'
import { formatCollectionTime } from '../collection/collectionDisplay'
import { ClassificationFinding, LocalizationFinding } from '../processing-progress/AnalysisAdvice'

export default function EvaluationDrawer({ row, onClose }: { row: AnalysisRow; onClose: () => void }) {
  const { analysis, review } = row
  return <Drawer title="分析结果" open width="min(720px, 100vw)" onClose={onClose}>
    <div className="daily-evaluation-detail">
      <Typography.Text strong>{row.name}</Typography.Text>
      <div><Typography.Text type="secondary">
        {[row.hardware, row.vllmVersion, row.model, formatCollectionTime(row.createdAt)].filter(Boolean).join(' · ')}
      </Typography.Text></div>
      {analysis.classification && <>
        <Divider />
        <Typography.Paragraph strong>问题分类</Typography.Paragraph>
        <ClassificationFinding classification={analysis.classification} />
      </>}
      {(analysis.localization || analysis.localization_error) && <>
        <Divider />
        <Typography.Paragraph strong>PR 定位</Typography.Paragraph>
        <LocalizationFinding data={analysis} showTitle={false} />
      </>}
      {review?.reason && <>
        <Divider />
        <Typography.Paragraph strong>不准确原因分析</Typography.Paragraph>
        <Typography.Paragraph>{review.reason}</Typography.Paragraph>
      </>}
      {review && <Space style={{ marginTop: 24 }}><Typography.Text type="secondary">
        上次评价 · {review.reviewer} · {formatCollectionTime(review.updatedAt)}
      </Typography.Text></Space>}
    </div>
  </Drawer>
}
