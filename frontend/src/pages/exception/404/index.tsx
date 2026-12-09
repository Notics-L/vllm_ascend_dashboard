import { Link } from '@umijs/max';
import { Button, Card, Result } from 'antd';
import React from 'react';
import { useT } from '@/utils/i18n';


const Exception404: React.FC = () => {
  const t = useT('exception');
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
