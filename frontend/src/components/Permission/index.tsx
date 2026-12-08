import { useAccess, useIntl } from '@umijs/max';
import { Tooltip } from 'antd';
import { cloneElement, isValidElement, type ReactNode } from 'react';

export type PermissionProps = {
  /** Permission code matching `backend/permissions.json`, e.g. 'system.users:manage' */
  code: string;
  /** 'hide' removes children when unauthorized; 'disable' disables the child element with a tooltip. */
  mode?: 'hide' | 'disable';
  /** Custom tooltip shown in 'disable' mode. */
  disabledTooltip?: string;
  /** Optional fallback rendered in 'hide' mode when unauthorized. */
  fallback?: ReactNode;
  children: ReactNode;
};

export default function Permission({
  code,
  mode = 'hide',
  disabledTooltip,
  fallback = null,
  children,
}: PermissionProps) {
  const access = useAccess();
  const intl = useIntl();
  const allowed = access.hasPermission(code);

  if (allowed) {
    return <>{children}</>;
  }

  if (mode === 'disable' && isValidElement<{ disabled?: boolean }>(children)) {
    return (
      <Tooltip
        title={
          disabledTooltip ?? intl.formatMessage({ id: 'common.noPermission' })
        }
      >
        <span style={{ display: 'inline-block', cursor: 'not-allowed' }}>
          {cloneElement(children, { disabled: true })}
        </span>
      </Tooltip>
    );
  }

  return <>{fallback}</>;
}
