import js from '@eslint/js'
import ts from 'typescript-eslint'
import globals from 'globals'
export default [
  {ignores:['node_modules/**','dist/**','profiles/**','data/**','logs/**']},
  js.configs.recommended, ...ts.configs.recommended,
  {files:['**/*.{ts,mjs}'],languageOptions:{globals:globals.node}},
  {files:['src/**/*.js'],languageOptions:{globals:globals.browser}},
  {files:['**/*.ts'],rules:{'no-undef':'off','@typescript-eslint/no-unused-vars':['error',{argsIgnorePattern:'^_'}]}}
]
