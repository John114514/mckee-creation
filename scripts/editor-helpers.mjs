/** CodeMirror 6 编辑器与工作台左栏的 Playwright 助手。 */

export async function selectLeftPanel(page, label) {
  await page.locator('.wb-left-head .segmented button', { hasText: label }).click()
}

export function editorContent(page, index = 0) {
  return page.locator('.markdown-editor .cm-content').nth(index)
}

export async function getEditorText(page, index = 0) {
  return editorContent(page, index).evaluate((element) =>
    [...element.querySelectorAll('.cm-line')]
      .map((line) => line.textContent ?? '')
      .join('\n'),
  )
}

export async function setEditorText(page, text, index = 0) {
  await editorContent(page, index).fill(text)
}

export async function focusEditor(page, index = 0) {
  await editorContent(page, index).focus()
}