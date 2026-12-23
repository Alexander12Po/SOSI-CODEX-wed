import 'dotenv/config'
import http from 'http'
import {
  makeWASocket,
  Browsers,
  fetchLatestWaWebVersion,
  DisconnectReason,
  downloadContentFromMessage,
  normalizeMessageContent
} from '@whiskeysockets/baileys'
import { Boom } from '@hapi/boom'
import pino from 'pino'
import qrcode from 'qrcode-terminal'
import QRCode from 'qrcode'
import NodeCache from 'node-cache'
import { handler } from './handler.js'
import { webcamApp } from './webcam.js'
import { botConfig } from './config.js'
import { handleGroupParticipantsUpdate } from './plugins/bienvenida.js'
import { cachearMensaje, manejarMensajeEliminado } from './plugins/antidelete.js'
import { useMongoAuthState, listRegisteredSessions, clearMongoAuthState } from './mongoAuthState.js'
import { restoreAllSessions } from './sessionManager.js'
import { guardarViewOnce } from './vvCache.js'
import { leerBoton } from './botones.js'
import { iniciarProgramador } from './practicaScheduler.js'
import { CARPETA_PAGINAS, RUTA_INDICE, paginasDisponibles, sincronizarIndice } from './plugins/practica.js'
import Practica from './models/Practica.js'
import AdmZip from 'adm-zip'
import fs from 'fs'
import path from 'path'
