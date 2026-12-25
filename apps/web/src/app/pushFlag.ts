/** Whether the creator wants to be told on this device. Small: read at every start. */
const KEY = 'rf.push'

export const wantsPush = (): boolean => {
  try {
    return localStorage.getItem(KEY) === 'on'
  } catch {
    return false
  }
}

export const setWantsPush = (on: boolean): void => {
  try {
    if (on) localStorage.setItem(KEY, 'on')
    else localStorage.removeItem(KEY)
  } catch {
    // Private mode: on until the app is closed.
  }
}
