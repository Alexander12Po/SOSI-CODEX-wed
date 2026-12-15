import { getOrCreateSession, getActiveSessionIds } from '../sessionManager.js'
import { registerSession } from '../mongoAuthState.js'

export const MAX_SESSIONS = 3

export default {