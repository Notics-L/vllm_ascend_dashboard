import { useState } from 'react'
import { ReloadOutlined, SettingOutlined } from '@ant-design/icons'
import { SettingDrawer } from '@ant-design/pro-components'
import { Button, Segmented, Tooltip } from 'antd'
import { defaults, palette, widths, type Appearance } from './appearance'
import './AppearanceSettings.css'

interface Props {
  settings: Appearance
  onChange: (settings: Appearance) => void
}

export default function AppearanceSettings({ settings, onChange }: Props) {
  const [open, setOpen] = useState(false)
  return (
    <div className="appearance-control">
      <Tooltip title="外观设置">
        <Button
          className="header-action-button appearance-button"
          icon={<SettingOutlined />}
          shape="circle"
          aria-label="外观设置"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen(true)}
        />
      </Tooltip>
      <SettingDrawer
        collapse={open}
        onCollapseChange={setOpen}
        themeOnly
        enableDarkTheme
        hideHintAlert
        hideCopyButton
        disableUrlParams
        colorList={palette}
        settings={settings}
        onSettingChange={({ navTheme, colorPrimary }) => {
          if ((navTheme === 'light' || navTheme === 'realDark') && colorPrimary &&
            (navTheme !== settings.navTheme || colorPrimary !== settings.colorPrimary)) {
            onChange({ ...settings, navTheme, colorPrimary })
          }
        }}
        drawerProps={{
          rootClassName: 'appearance-drawer',
          title: '外观设置',
          width: 340,
          closable: true,
          footer: (
            <div className="appearance-options">
              <div className="appearance-width">
                <span>侧栏宽度</span>
                <Segmented
                  block
                  aria-label="侧栏宽度"
                  options={widths}
                  value={settings.siderWidth}
                  onChange={siderWidth => onChange({ ...settings, siderWidth })}
                />
              </div>
              <Button block icon={<ReloadOutlined />} onClick={() => onChange(defaults)}>恢复默认</Button>
            </div>
          ),
        }}
      />
    </div>
  )
}
