import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ColorPicker,
  ColorArea,
  ColorSlider,
  SliderTrack,
  ColorThumb,
  ColorField,
  Input as ChannelInput,
  ColorSwatch,
  ColorSwatchPicker,
  ColorSwatchPickerItem,
  getColorChannels,
  parseColor,
  type Color,
  type ColorSpace,
} from 'react-aria-components'
import type { ColorPickerProps } from './color-picker.js'
import { Button } from './button.js'
import { Input } from './input.js'

const validHex = /^#?(?:[a-f\d]{3}|[a-f\d]{6})$/i
const thumb =
  'size-4 rounded-full border-2 border-white shadow-md ring-1 ring-black/40 data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2'
const swatch = 'size-6 rounded-full border border-ui-border-strong'
const field =
  'h-8 min-w-0 w-full rounded-md bg-ui-bg-field px-1 text-center text-xs shadow-borders-base focus-visible:ring-2 focus-visible:ring-ui-border-interactive'

export default function ColorEditor({
  value,
  defaultColor,
  alpha,
  presets,
  renderPreview,
  onChange,
  onCommit,
  onCancel,
  invalid,
}: ColorPickerProps & { value: string; defaultColor: string }) {
  const { t } = useTranslation('dashboard')
  const palette = presets ?? [
    { name: t('colorPicker.gray'), color: '#64748b' },
    { name: t('colorPicker.red'), color: '#ef4444' },
    { name: t('colorPicker.orange'), color: '#f97316' },
    { name: t('colorPicker.amber'), color: '#f59e0b' },
    { name: t('colorPicker.yellow'), color: '#eab308' },
    { name: t('colorPicker.lime'), color: '#84cc16' },
    { name: t('colorPicker.green'), color: '#22c55e' },
    { name: t('colorPicker.teal'), color: '#14b8a6' },
    { name: t('colorPicker.cyan'), color: '#06b6d4' },
    { name: t('colorPicker.blue'), color: '#3b82f6' },
    { name: t('colorPicker.violet'), color: '#8b5cf6' },
    { name: t('colorPicker.pink'), color: '#ec4899' },
  ]
  const [color, setColor] = useState(() => parseColor(value))
  const [format, setFormat] = useState<'hex' | ColorSpace>('hex')
  const [input, setInput] = useState<string>()
  const serialize = (next: Color) => next.toString(alpha ? 'hexa' : 'hex').toLowerCase()
  function change(next: Color) {
    setInput(undefined)
    setColor(next)
    onChange?.(serialize(next))
  }
  const bad = input !== undefined && !validHex.test(input)
  return (
    <ColorPicker value={color} onChange={change}>
      <div
        className="grid gap-4 text-sm"
        onKeyDown={(event) => {
          if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault()
        }}
      >
        <ColorArea data-slot="color-area" xName="color-area-x" yName="color-area-y" colorSpace="hsb" xChannel="saturation" yChannel="brightness" className="h-36 rounded-md">
          <ColorThumb className={thumb} />
        </ColorArea>
        {(['hue', 'alpha'] as const).map(
          (channel) =>
            (alpha || channel === 'hue') && (
              <ColorSlider key={channel} data-slot={`color-slider-${channel}`} name={`color-${channel}`} channel={channel} colorSpace="hsb">
                <SliderTrack className="h-3 rounded-full">
                  <ColorThumb className={thumb + ' top-1/2'} />
                </SliderTrack>
              </ColorSlider>
            ),
        )}
        <div className="flex items-center gap-2">
          <select
            className="h-8 rounded-md bg-ui-bg-field text-xs"
            aria-label={t('colorPicker.format')}
            value={format}
            onChange={(event) => {
              setInput(undefined)
              setFormat(event.target.value as typeof format)
            }}
          >
            {['hex', 'rgb', 'hsl', 'hsb'].map((space) => (
              <option key={space} value={space}>
                {space.toUpperCase()}
              </option>
            ))}
          </select>
          {format === 'hex' ? (
            <Input
              aria-label={t('colorPicker.hex')}
              className={field}
              aria-invalid={bad}
              value={input ?? color.toString('hex')}
              onChange={(event) => {
                const raw = event.target.value
                const digits = raw.replace(/^#/, '')
                if (validHex.test(raw))
                  change(parseColor('#' + digits).withChannelValue('alpha', color.getChannelValue('alpha')))
                setInput(raw)
              }}
            />
          ) : (
            getColorChannels(format).map((channel) => (
              <ColorField key={format + channel} colorSpace={format} channel={channel} className="min-w-0">
                <ChannelInput className={field} />
              </ColorField>
            ))
          )}
          <span className="shrink-0">
            {renderPreview?.(serialize(color)) ?? <ColorSwatch className={swatch} />}
          </span>
        </div>
        {bad && (
          <p role="alert" className="text-ui-fg-error">
            {t('colorPicker.invalid')}
          </p>
        )}
        {!!palette.length && (
          <div className="grid gap-2">
            <span>{t('colorPicker.presets')}</span>
            <ColorSwatchPicker
              aria-label={t('colorPicker.presets')}
              className="grid grid-cols-6 justify-items-center gap-2"
            >
              {palette.map((item) => (
                <ColorSwatchPickerItem
                  key={item.color}
                  color={item.color}
                  aria-label={item.name}
                  className="rounded-full data-[selected]:ring-2 data-[selected]:ring-ui-fg-base data-[selected]:ring-offset-2 data-[focus-visible]:outline-2 data-[focus-visible]:outline-ui-border-interactive"
                >
                  <ColorSwatch className={swatch} />
                </ColorSwatchPickerItem>
              ))}
            </ColorSwatchPicker>
          </div>
        )}
        <div className="flex gap-2">
          <Button
            type="button"
            variant="ghost"
            className="me-auto"
            onClick={() => change(parseColor(defaultColor))}
          >
            {t('colorPicker.reset')}
          </Button>
          <Button type="button" variant="secondary" onClick={onCancel}>
            {t('colorPicker.cancel')}
          </Button>
          <Button type="button" disabled={invalid || bad} onClick={() => onCommit?.(serialize(color))}>
            {t('colorPicker.apply')}
          </Button>
        </div>
      </div>
    </ColorPicker>
  )
}
