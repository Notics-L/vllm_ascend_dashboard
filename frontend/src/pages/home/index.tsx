import { PageContainer } from '@ant-design/pro-components';
import { useModel } from '@umijs/max';
import { Card, Descriptions, Empty, Tag } from 'antd';
import { createModuleI18n } from '@/utils/i18n';

const i18n = createModuleI18n('home');

export default function HomePage() {
  const { initialState } = useModel('@@initialState');
  const { t } = i18n.useI18n();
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
          <Descriptions.Item label={t('currentUser')}>
            {currentUser?.name ?? '-'}
          </Descriptions.Item>
          <Descriptions.Item label={t('role')}>
            <Tag color="blue">{currentUser?.access ?? '-'}</Tag>
          </Descriptions.Item>
        </Descriptions>
        <Empty description={t('empty')} />
      </Card>
    </PageContainer>
  );
}
