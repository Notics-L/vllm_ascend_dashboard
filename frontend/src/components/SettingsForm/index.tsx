import type { ReactNode } from 'react';

export function SettingsSection({
  title,
  description,
  icon,
  children,
}: {
  title: string;
  description?: string;
  icon?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="ui-section">
      <div className="ui-section__head">
        {icon ? <span className="ui-section__icon">{icon}</span> : null}
        <span className="ui-section__title">{title}</span>
      </div>
      {description ? <div className="ui-section__desc">{description}</div> : null}
      <div>{children}</div>
    </section>
  );
}

export function SettingsRow({
  title,
  description,
  size = 'default',
  children,
}: {
  title: string;
  description?: string;
  size?: 'default' | 'sm';
  children: ReactNode;
}) {
  return (
    <div className="ui-row">
      <div className="ui-row__meta">
        <div className="ui-row__title">{title}</div>
        {description ? <div className="ui-row__desc">{description}</div> : null}
      </div>
      <div
        className={`ui-row__control${size === 'sm' ? ' ui-row__control--sm' : ''}`}
      >
        {children}
      </div>
    </div>
  );
}

export function SettingsFooter({ children }: { children: ReactNode }) {
  return <div className="ui-footer">{children}</div>;
}
