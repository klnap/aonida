import { createContext, useContext } from 'react'
import type { RichTextFeatureDefinition } from '@klnap/cms-backend/browser'

export const RichTextFeaturesContext = createContext<readonly RichTextFeatureDefinition[]>([])
export const RichTextFeatureLoaderContext = createContext<(() => Promise<readonly RichTextFeatureDefinition[]>) | undefined>(undefined)
export function useRichTextFeatures(): readonly RichTextFeatureDefinition[] { return useContext(RichTextFeaturesContext) }
export function useRichTextFeatureLoader(): (() => Promise<readonly RichTextFeatureDefinition[]>) | undefined { return useContext(RichTextFeatureLoaderContext) }
