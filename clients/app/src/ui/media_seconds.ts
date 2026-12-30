// Null when the length can't be read. A browser's own recording can lack it, and
// then a jump past its end finds it.
export async function mediaSeconds(media: HTMLMediaElement) {
  if (media.duration === Infinity) {
    const known = new Promise<void>((resolve) => { media.ondurationchange = () => { if (media.duration !== Infinity) resolve() } })
    media.currentTime = 1e7
    await known
    media.ondurationchange = null
    media.currentTime = 0
  }
  return Number.isFinite(media.duration) ? media.duration : null
}
