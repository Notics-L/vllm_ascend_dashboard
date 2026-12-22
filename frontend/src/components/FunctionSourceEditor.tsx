import CodeMirror, { EditorView } from '@uiw/react-codemirror'
import { python } from '@codemirror/lang-python'
import { oneDark } from '@codemirror/theme-one-dark'

const extensions = [
  python(),
  EditorView.contentAttributes.of({ 'aria-label': 'Python 3.12 代码', spellcheck: 'false' }),
]

export default function FunctionSourceEditor({ value = '', onChange }: {
  value?: string
  onChange?: (value: string) => void
}) {
  return <CodeMirror value={value} onChange={onChange} theme={oneDark}
    extensions={extensions} height="clamp(320px, 43vh, 540px)"
    basicSetup={{ tabSize: 4, foldGutter: false, highlightActiveLineGutter: true }} />
}
