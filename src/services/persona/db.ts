import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import type { Persona } from './types.js'

/** 人设独立小库：与聊天会话库（chat-demo）分开，互不影响升级路径 */
const DB_NAME = 'chatbox-persona'
const DB_VERSION = 1

interface PersonaDB extends DBSchema {
  personas: { key: string; value: Persona }
}

let dbPromise: Promise<IDBPDatabase<PersonaDB>> | null = null

const getDB = () =>
  (dbPromise ??= openDB<PersonaDB>(DB_NAME, DB_VERSION, {
    upgrade(db) {
      if (!db.objectStoreNames.contains('personas')) {
        db.createObjectStore('personas', { keyPath: 'id' })
      }
    },
  }).catch((error: unknown) => {
    dbPromise = null
    throw error
  }))

export const loadPersonas = async (): Promise<Persona[]> => (await getDB()).getAll('personas')

export const savePersona = async (persona: Persona): Promise<void> => {
  await (await getDB()).put('personas', persona)
}

export const deletePersona = async (id: string): Promise<void> => {
  await (await getDB()).delete('personas', id)
}
