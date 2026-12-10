import {
  BranchesOutlined,
  ClockCircleOutlined,
  DashboardOutlined,
  GithubOutlined,
  MailOutlined,
  ReloadOutlined,
  SettingOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import { PageContainer } from '@ant-design/pro-components';
import {
  SettingsFooter,
  SettingsRow,
  SettingsSection,
} from '@/components/SettingsForm';
import { useT } from '@/utils/i18n';
import {
  App,
  Button,
  Form,
  Input,
  InputNumber,
  Switch,
  Tabs,
  Tag,
} from 'antd';
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import {
  type SystemStatus,
  getSystemConfig,
  getSystemStatus,
  updateAppConfig,
  updateGitHubConfig,
  updateSmtpConfig,
  updateSyncConfig,
} from '@/services/systemConfig';

type TabKey = 'overview' | 'app' | 'github' | 'sync' | 'smtp';

function tabLabel(icon: ReactNode, text: string) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      {icon}
      {text}
    </span>
  );
}

export default function SystemConfigPage() {
  const t = useT('systemConfig');
  const { message } = App.useApp();
  const [active, setActive] = useState<TabKey>('overview');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string>();
  const [status, setStatus] = useState<SystemStatus>();

  const [appForm] = Form.useForm();
  const [githubForm] = Form.useForm();
  const [syncForm] = Form.useForm();
  const [smtpForm] = Form.useForm();

  const smtpEnabled: boolean = Form.useWatch('enabled', smtpForm) ?? false;
  const tlsEnabled: boolean = Form.useWatch('use_tls', smtpForm) ?? false;
  const debugEnabled: boolean = Form.useWatch('debug', appForm) ?? false;
  const ciForce: boolean =
    Form.useWatch('ci_sync_force_full_refresh', syncForm) ?? false;
  const ciAuto: boolean =
    Form.useWatch('ci_auto_failure_analysis_enabled', syncForm) ?? false;
  const dependentDisabled = loading || !smtpEnabled;

  const statusLabel = (value: boolean) =>
    value ? t('status.enabled') : t('status.disabled');

  const load = async () => {
    setLoading(true);
    try {
      const [config, statusData] = await Promise.all([
        getSystemConfig(),
        getSystemStatus(),
      ]);
      setStatus(statusData);
      appForm.setFieldsValue(config.app);
      githubForm.setFieldsValue({
        owner: config.github.owner,
        repo: config.github.repo,
        token: '',
        clear_token: false,
      });
      syncForm.setFieldsValue(config.sync);
      smtpForm.setFieldsValue({ ...config.smtp, password: '' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = async (key: string, run: () => Promise<unknown>) => {
    setSaving(key);
    try {
      await run();
      message.success(t('saved'));
      await load();
    } finally {
      setSaving(undefined);
    }
  };

  const overview = (
    <div className="ui-section">
      <div className="ui-stat-grid">
        <div className="ui-stat">
          <div className="ui-stat__label">{t('overview.environment')}</div>
          <div className="ui-stat__value">{status?.environment ?? '-'}</div>
        </div>
        <div className="ui-stat">
          <div className="ui-stat__label">{t('overview.database')}</div>
          <div className="ui-stat__value">
            <span
              className="ui-stat__dot"
              style={{
                background: status?.database_connected ? '#52c41a' : '#ff4d4f',
              }}
            />
            {status?.database_connected
              ? t('overview.connected')
              : t('overview.disconnected')}
          </div>
        </div>
        <div className="ui-stat">
          <div className="ui-stat__label">{t('overview.github')}</div>
          <div className="ui-stat__value">
            <span
              className="ui-stat__dot"
              style={{
                background: status?.github_configured ? '#52c41a' : '#bfbfbf',
              }}
            />
            {status?.github_configured
              ? t('overview.configured')
              : t('overview.notConfigured')}
          </div>
        </div>
        <div className="ui-stat">
          <div className="ui-stat__label">{t('overview.ciInterval')}</div>
          <div className="ui-stat__value">
            {status?.ci_sync_interval_minutes ?? '-'}
          </div>
        </div>
      </div>
    </div>
  );

  const appTab = (
    <Form form={appForm} layout="vertical" disabled={loading}>
      <SettingsSection
        title={t('sections.app')}
        description={t('sections.appDesc')}
        icon={<SettingOutlined />}
      >
        <SettingsRow title={t('app.environment')}>
          <Form.Item name="environment" noStyle>
            <Input variant="filled" />
          </Form.Item>
        </SettingsRow>
        <SettingsRow title={t('app.timezone')}>
          <Form.Item name="timezone" noStyle>
            <Input variant="filled" />
          </Form.Item>
        </SettingsRow>
        <SettingsRow title={t('app.logLevel')}>
          <Form.Item name="log_level" noStyle>
            <Input variant="filled" />
          </Form.Item>
        </SettingsRow>
        <SettingsRow title={t('app.debug')}>
          <span className="ui-switch-label">{statusLabel(debugEnabled)}</span>
          <Form.Item name="debug" valuePropName="checked" noStyle>
            <Switch />
          </Form.Item>
        </SettingsRow>
      </SettingsSection>
      <SettingsFooter>
        <Button onClick={() => void load()}>{t('action.reset')}</Button>
        <Button
          type="primary"
          loading={saving === 'app'}
          onClick={() =>
            submit('app', async () => {
              const values = await appForm.validateFields();
              await updateAppConfig(values);
            })
          }
        >
          {t('common.save')}
        </Button>
      </SettingsFooter>
    </Form>
  );

  const githubTab = (
    <Form form={githubForm} layout="vertical" disabled={loading}>
      <SettingsSection
        title={t('sections.github')}
        description={t('sections.githubDesc')}
        icon={<GithubOutlined />}
      >
        <SettingsRow title={t('github.owner')}>
          <Form.Item name="owner" noStyle>
            <Input variant="filled" />
          </Form.Item>
        </SettingsRow>
        <SettingsRow title={t('github.repo')}>
          <Form.Item name="repo" noStyle>
            <Input variant="filled" />
          </Form.Item>
        </SettingsRow>
        <SettingsRow
          title={t('github.token')}
          description={t('github.tokenConfigured')}
        >
          <Form.Item name="token" noStyle>
            <Input.Password
              variant="filled"
              placeholder={t('github.tokenKeep')}
            />
          </Form.Item>
        </SettingsRow>
        <SettingsRow title={t('github.clearToken')}>
          <Form.Item name="clear_token" valuePropName="checked" noStyle>
            <Switch />
          </Form.Item>
        </SettingsRow>
      </SettingsSection>
      <SettingsFooter>
        <Button onClick={() => void load()}>{t('action.reset')}</Button>
        <Button
          type="primary"
          loading={saving === 'github'}
          onClick={() =>
            submit('github', async () => {
              const values = await githubForm.validateFields();
              await updateGitHubConfig({
                owner: values.owner,
                repo: values.repo,
                token: values.token || undefined,
                clear_token: Boolean(values.clear_token),
              });
            })
          }
        >
          {t('common.save')}
        </Button>
      </SettingsFooter>
    </Form>
  );

  const syncTab = (
    <Form form={syncForm} layout="vertical" disabled={loading}>
      <SettingsSection
        title={t('sections.ciSync')}
        icon={<BranchesOutlined />}
      >
        <SettingsRow title={t('sync.ciInterval')}>
          <Form.Item name="ci_sync_interval_minutes" noStyle>
            <InputNumber min={1} variant="filled" addonAfter={t('unit.minutes')} />
          </Form.Item>
        </SettingsRow>
        <SettingsRow title={t('sync.ciDaysBack')}>
          <Form.Item name="ci_sync_days_back" noStyle>
            <InputNumber min={1} variant="filled" addonAfter={t('unit.days')} />
          </Form.Item>
        </SettingsRow>
        <SettingsRow title={t('sync.ciMaxRuns')} size="sm">
          <Form.Item name="ci_sync_max_runs_per_workflow" noStyle>
            <InputNumber min={1} variant="filled" />
          </Form.Item>
        </SettingsRow>
        <SettingsRow title={t('sync.ciForceFull')}>
          <span className="ui-switch-label">{statusLabel(ciForce)}</span>
          <Form.Item
            name="ci_sync_force_full_refresh"
            valuePropName="checked"
            noStyle
          >
            <Switch />
          </Form.Item>
        </SettingsRow>
        <SettingsRow title={t('sync.ciAutoAnalysis')}>
          <span className="ui-switch-label">{statusLabel(ciAuto)}</span>
          <Form.Item
            name="ci_auto_failure_analysis_enabled"
            valuePropName="checked"
            noStyle
          >
            <Switch />
          </Form.Item>
        </SettingsRow>
      </SettingsSection>
      <SettingsSection
        title={t('sections.modelSync')}
        icon={<ClockCircleOutlined />}
      >
        <SettingsRow title={t('sync.modelInterval')}>
          <Form.Item name="model_sync_interval_minutes" noStyle>
            <InputNumber min={1} variant="filled" addonAfter={t('unit.minutes')} />
          </Form.Item>
        </SettingsRow>
        <SettingsRow title={t('sync.modelDaysBack')}>
          <Form.Item name="model_sync_days_back" noStyle>
            <InputNumber min={1} variant="filled" addonAfter={t('unit.days')} />
          </Form.Item>
        </SettingsRow>
        <SettingsRow title={t('sync.modelRunsLimit')} size="sm">
          <Form.Item name="model_sync_runs_limit" noStyle>
            <InputNumber min={1} variant="filled" />
          </Form.Item>
        </SettingsRow>
        <SettingsRow title={t('sync.retention')}>
          <Form.Item name="data_retention_days" noStyle>
            <InputNumber min={1} variant="filled" addonAfter={t('unit.days')} />
          </Form.Item>
        </SettingsRow>
        <SettingsRow title={t('sync.projectCache')}>
          <Form.Item name="project_dashboard_cache_interval_minutes" noStyle>
            <InputNumber min={1} variant="filled" addonAfter={t('unit.minutes')} />
          </Form.Item>
        </SettingsRow>
        <SettingsRow title={t('sync.githubCacheDir')}>
          <Form.Item name="github_cache_dir" noStyle>
            <Input variant="filled" />
          </Form.Item>
        </SettingsRow>
      </SettingsSection>
      <SettingsFooter>
        <Button onClick={() => void load()}>{t('action.reset')}</Button>
        <Button
          type="primary"
          loading={saving === 'sync'}
          onClick={() =>
            submit('sync', async () => {
              const values = await syncForm.validateFields();
              await updateSyncConfig(values);
            })
          }
        >
          {t('common.save')}
        </Button>
      </SettingsFooter>
    </Form>
  );

  const smtpTab = (
    <Form form={smtpForm} layout="vertical" disabled={loading}>
      <SettingsSection
        title={t('sections.smtp')}
        description={t('sections.smtpDesc')}
        icon={<MailOutlined />}
      >
        <SettingsRow title={t('smtp.enabled')}>
          <span className="ui-switch-label">{statusLabel(smtpEnabled)}</span>
          <Form.Item name="enabled" valuePropName="checked" noStyle>
            <Switch />
          </Form.Item>
        </SettingsRow>
        <SettingsRow title={t('smtp.useTls')}>
          <span className="ui-switch-label">{statusLabel(tlsEnabled)}</span>
          <Form.Item name="use_tls" valuePropName="checked" noStyle>
            <Switch disabled={dependentDisabled} />
          </Form.Item>
        </SettingsRow>
        <SettingsRow title={t('smtp.host')}>
          <Form.Item name="host" noStyle>
            <Input variant="filled" disabled={dependentDisabled} />
          </Form.Item>
        </SettingsRow>
        <SettingsRow title={t('smtp.port')} size="sm">
          <Form.Item name="port" noStyle>
            <InputNumber
              min={1}
              max={65535}
              variant="filled"
              disabled={dependentDisabled}
            />
          </Form.Item>
        </SettingsRow>
        <SettingsRow title={t('smtp.username')}>
          <Form.Item name="username" noStyle>
            <Input variant="filled" disabled={dependentDisabled} />
          </Form.Item>
        </SettingsRow>
        <SettingsRow title={t('smtp.password')}>
          <Form.Item name="password" noStyle>
            <Input.Password
              variant="filled"
              placeholder={t('smtp.passwordKeep')}
              disabled={dependentDisabled}
            />
          </Form.Item>
        </SettingsRow>
        <SettingsRow title={t('smtp.from')}>
          <Form.Item name="from_address" noStyle>
            <Input variant="filled" disabled={dependentDisabled} />
          </Form.Item>
        </SettingsRow>
      </SettingsSection>
      <SettingsFooter>
        <Button onClick={() => void load()}>{t('action.reset')}</Button>
        <Button
          type="primary"
          loading={saving === 'smtp'}
          onClick={() =>
            submit('smtp', async () => {
              const values = await smtpForm.validateFields();
              await updateSmtpConfig({
                enabled: values.enabled,
                host: values.host,
                port: values.port,
                username: values.username,
                password: values.password || undefined,
                from_address: values.from_address,
                use_tls: values.use_tls,
              });
            })
          }
        >
          {t('common.save')}
        </Button>
      </SettingsFooter>
    </Form>
  );

  return (
    <PageContainer title={false}>
      <div className="ui-settings">
        <div className="ui-card">
          <div className="ui-card__head">
            <div>
              <div className="ui-card__title">
                <SettingOutlined style={{ color: 'var(--ui-primary)' }} />
                {t('page.title')}
              </div>
              <div className="ui-card__desc">{t('page.desc')}</div>
            </div>
            <div className="ui-card__meta">
              {status?.environment ? (
                <Tag color="blue">{status.environment}</Tag>
              ) : null}
              <Button
                type="text"
                icon={<ReloadOutlined />}
                loading={loading}
                onClick={() => void load()}
              >
                {t('page.refresh')}
              </Button>
            </div>
          </div>
          <Tabs
            className="ui-tabs"
            activeKey={active}
            onChange={(key) => setActive(key as TabKey)}
            items={[
              {
                key: 'overview',
                label: tabLabel(<DashboardOutlined />, t('tabs.overview')),
                children: overview,
              },
              {
                key: 'app',
                label: tabLabel(<SettingOutlined />, t('tabs.app')),
                children: appTab,
              },
              {
                key: 'github',
                label: tabLabel(<GithubOutlined />, t('tabs.github')),
                children: githubTab,
              },
              {
                key: 'sync',
                label: tabLabel(<SyncOutlined />, t('tabs.sync')),
                children: syncTab,
              },
              {
                key: 'smtp',
                label: tabLabel(<MailOutlined />, t('tabs.smtp')),
                children: smtpTab,
              },
            ]}
          />
        </div>
      </div>
    </PageContainer>
  );
}
