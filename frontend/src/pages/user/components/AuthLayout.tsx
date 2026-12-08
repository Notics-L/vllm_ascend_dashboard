import { GithubOutlined } from '@ant-design/icons';
import { Helmet, SelectLang } from '@umijs/max';
import { createStyles } from 'antd-style';
import type { ReactNode } from 'react';
import { Footer } from '@/components';
import Settings from '../../../../config/defaultSettings';

const useStyles = createStyles(({ token }) => ({
  page: {
    minHeight: '100vh',
    display: 'flex',
    flexDirection: 'column',
    background:
      'radial-gradient(circle at 20% 20%, rgba(22, 119, 255, 0.08), transparent 45%), radial-gradient(circle at 80% 10%, rgba(114, 46, 209, 0.06), transparent 40%), #f5f7fa',
    position: 'relative',
  },
  lang: {
    width: 40,
    height: 40,
    lineHeight: '40px',
    position: 'fixed',
    top: 16,
    right: 20,
    borderRadius: token.borderRadius,
    zIndex: 10,
    ':hover': {
      backgroundColor: token.colorBgTextHover,
    },
  },
  main: {
    flex: 1,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '48px 16px 24px',
  },
  card: {
    width: '100%',
    maxWidth: 400,
    background: 'rgba(255, 255, 255, 0.92)',
    backdropFilter: 'blur(12px)',
    borderRadius: 16,
    padding: '36px 32px 28px',
    border: '1px solid rgba(0, 0, 0, 0.06)',
    boxShadow: '0 12px 40px rgba(15, 23, 42, 0.07)',
  },
  header: {
    textAlign: 'center',
    marginBottom: 28,
  },
  brandRow: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    marginBottom: 8,
  },
  logo: {
    width: 34,
    height: 34,
    objectFit: 'contain',
  },
  title: {
    fontSize: 22,
    fontWeight: 600,
    color: token.colorTextHeading,
    letterSpacing: '-0.01em',
    margin: 0,
  },
  subtitle: {
    fontSize: 13,
    color: token.colorTextSecondary,
    margin: 0,
  },
  footerBar: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 18,
    paddingTop: 16,
    borderTop: '1px solid rgba(0, 0, 0, 0.06)',
    fontSize: 13,
    color: token.colorTextSecondary,
  },
  githubLinkBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    padding: '5px 10px',
    marginLeft: -10,
    borderRadius: 8,
    border: 'none',
    background: 'transparent',
    fontSize: 13,
    fontWeight: 500,
    color: '#24292f',
    cursor: 'pointer',
    transition: 'all 0.2s ease',
    ':hover': {
      background: 'rgba(36, 41, 47, 0.06)',
      color: '#000',
    },
  },
  githubIcon: {
    fontSize: 17,
  },
}));

type AuthLayoutProps = {
  pageTitle: string;
  subtitle: string;
  showGitHub?: boolean;
  onGitHubClick?: () => void;
  footerLink?: ReactNode;
  children: ReactNode;
};

export default function AuthLayout({
  pageTitle,
  subtitle,
  showGitHub = false,
  onGitHubClick,
  footerLink,
  children,
}: AuthLayoutProps) {
  const { styles } = useStyles();
  const hasFooter = showGitHub || Boolean(footerLink);

  return (
    <div className={styles.page}>
      <Helmet>
        <title>
          {pageTitle}
          {Settings.title ? ` - ${Settings.title}` : ''}
        </title>
      </Helmet>
      <div className={styles.lang} data-lang>
        {SelectLang && <SelectLang />}
      </div>

      <div className={styles.main}>
        <div className={styles.card}>
          <div className={styles.header}>
            <div className={styles.brandRow}>
              <img className={styles.logo} alt="logo" src="/logo.svg" />
              <h1 className={styles.title}>vLLM Ascend</h1>
            </div>
            <p className={styles.subtitle}>{subtitle}</p>
          </div>

          {children}

          {hasFooter && (
            <div className={styles.footerBar}>
              <div>
                {showGitHub && (
                  <button
                    type="button"
                    onClick={onGitHubClick}
                    className={styles.githubLinkBtn}
                  >
                    <GithubOutlined className={styles.githubIcon} />
                    <span>GitHub</span>
                  </button>
                )}
              </div>
              <div>{footerLink}</div>
            </div>
          )}
        </div>
      </div>

      <Footer />
    </div>
  );
}
