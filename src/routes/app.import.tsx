import { createFileRoute } from '@tanstack/react-router'
import { ImportPage } from './app.settings.import'

export const Route = createFileRoute('/app/import')({ component: ImportPage })
