import { createStyles } from 'antd-style';
import type React from 'react';

const useStyles = createStyles(({ token }) => ({
  footer: {
    padding: '12px 16px',
    textAlign: 'center',
    color: token.colorTextQuaternary,
    fontSize: 12,
  },
}));

const Footer: React.FC = () => {
  const { styles } = useStyles();
  const year = new Date().getFullYear();

  return (
    <div className={styles.footer}>vLLM Ascend Dashboard &copy; {year}</div>
  );
};

export default Footer;
