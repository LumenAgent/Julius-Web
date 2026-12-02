export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fallback for non-HTTPS LAN origins and mobile browsers
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('contenteditable', 'true')
    area.style.position = 'fixed'
    area.style.top = '0'
    area.style.left = '0'
    area.style.width = '1px'
    area.style.height = '1px'
    area.style.padding = '0'
    area.style.border = 'none'
    area.style.outline = 'none'
    area.style.boxShadow = 'none'
    area.style.background = 'transparent'
    area.style.fontSize = '16px'
    area.style.opacity = '0.01'
    document.body.appendChild(area)
    area.focus()
    area.select()
    area.setSelectionRange(0, text.length)
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    return ok
  } catch {
    return false
  }
}
