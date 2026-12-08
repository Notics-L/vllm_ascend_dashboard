import { PageContainer } from '@ant-design/pro-components';
import { useIntl, useModel } from '@umijs/max';
import { Card, Descriptions, Empty, Tag } from 'antd';

export default function HomePage() {
  const { initialState } = useModel('@@initialState');
  const intl = useIntl();
  const currentUser = initialState?.currentUser;

  return (
    <PageContainer title={false}>
      <Card>
        <Descriptions
          title="vLLM Ascend Dashboard"
          column={2}
          size="small"
          style={{ marginBottom: 24 }}
        >
          <Descriptions.Item
            label={intl.formatMessage({ id: 'home.currentUser' })}
          >
            {currentUser?.name ?? '-'}
          </Descriptions.Item>
          <Descriptions.Item label={intl.formatMessage({ id: 'home.role' })}>
            <Tag color="blue">{currentUser?.access ?? '-'}</Tag>
          </Descriptions.Item>
        </Descriptions>
        <Empty description={intl.formatMessage({ id: 'home.empty' })} />
      </Card>
    </PageContainer>
  );
}
