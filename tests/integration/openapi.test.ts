import { it, expect } from 'vitest'
import SwaggerParser from '@apidevtools/swagger-parser'
it('validates the checked-in OpenAPI contract and both create endpoints', async () => {
  const doc = await SwaggerParser.validate('docs/openapi.yaml')
  for (const path of ['/jobs', '/bindAccount'])
    expect(doc.paths?.[path]?.post?.responses[202]).toBeDefined()
})
