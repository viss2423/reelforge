/**
 * Text panel (reached from deep links and the Ask bar; the dock's Text tool inserts text at
 * once): add plain text or a trending preset at the playhead, then edit it in its sheet.
 */
import { Type } from 'lucide-react'
import { Button } from '@/components/Button.tsx'
import { usePacksData } from '../hooks.ts'
import { catalog } from '../model/catalog.ts'
import { TextPresetGallery } from '../sections/TextSection.tsx'
import { insertText } from '../tools.tsx'
import { PanelBody, Section } from '../ui.tsx'

export function TextPanel() {
  const packs = usePacksData()
  const hasPresets = catalog(packs, 'textPresets').length > 0
  return (
    <PanelBody>
      <Button block icon={<Type size={18} strokeWidth={1.75} />} onClick={() => insertText()}>
        Add text
      </Button>
      {hasPresets && (
        <Section title="Styles">
          <TextPresetGallery onPick={(p) => insertText(undefined, p)} />
        </Section>
      )}
    </PanelBody>
  )
}
