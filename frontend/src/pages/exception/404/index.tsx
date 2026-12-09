import { Link } from '@umijs/max';
import { Button, Card, Result } from 'antd';
import React from 'react';
import { createModuleI18n } from '@/utils/i18n';

const i18n = createModuleI18n('exception');

const Exception404: React.FC = () => {
  const { t } = i18n.useI18n();
  return (
    <Card variant="borderless">
      <Result
        status="404"
        title="404"
        subTitle={t('title')}
        extra={
          <Link to="/" prefetch>
            <Button type="primary">{t('backHome')}</Button>
          </Link>
        }
      />
    </Card>
  );
};

export default Exception404;
