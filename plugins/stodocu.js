import fs from 'fs'
import path from 'path'
import { downloadContentFromMessage } from '@whiskeysockets/baileys'

// Carpeta para guardar los PDFs
const PDFS_DIR = path.join(process.cwd(), 'pdfs', 'studocu')

// Asegurar que la carpeta existe
if (!fs.existsSync(PDFS_DIR)) {
  fs.mkdirSync(PDFS_DIR, { recursive: true })
}

export default {
  command: ['studocu', 'pdf', 'documentos'],
  cost: 0,
  description: 'Gestor de PDFs de Studocu',
  
  async exec({ sock, msg, from, args, sender, body }) {
    const texto = body.toLowerCase().trim()
    
    // Si el usuario envía un PDF (documento)
    if (msg.message?.documentMessage) {
      const doc = msg.message.documentMessage
      const fileName = doc.fileName || 'documento.pdf'
      
      // Solo aceptar PDFs
      if (!/\.pdf$/i.test(fileName)) {
        await sock.sendMessage(from, { 
          text: '⚠️ Solo acepto archivos PDF. Envía un archivo con extensión .pdf' 
        }, { quoted: msg })
        return
      }
      
      try {
        // Descargar el PDF
        const stream = await downloadContentFromMessage(doc, 'document')
        const chunks = []
        for await (const chunk of stream) {
          chunks.push(chunk)
        }
        const buffer = Buffer.concat(chunks)
        
        // Generar nombre único con timestamp
        const timestamp = Date.now()
        const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_')
        const filename = `studocu_${timestamp}_${safeName}`
        const filepath = path.join(PDFS_DIR, filename)
        
        // Guardar el archivo
        fs.writeFileSync(filepath, buffer)
        
        const sizeKB = (buffer.length / 1024).toFixed(2)
        
        await sock.sendMessage(from, { 
          text: `✅ *¡PDF recibido y guardado!*\n\n` +
                `📄 *Archivo:* ${filename}\n` +
                `📦 *Tamaño:* ${sizeKB} KB\n` +
                `📅 *Fecha:* ${new Date().toLocaleString('es-PE')}\n\n` +
                `*Comandos disponibles:*\n` +
                `• .lista - Ver PDFs guardados\n` +
                `• .studocu ayuda - Instrucciones de descarga` 
        }, { quoted: msg })
        
        console.log(`📥 PDF guardado: ${filename} (${sizeKB} KB) de ${sender}`)
        
      } catch (error) {
        console.error('❌ Error al guardar PDF:', error)
        await sock.sendMessage(from, { 
          text: '❌ Ocurrió un error al guardar el PDF. Intenta de nuevo.' 
        }, { quoted: msg })
      }
      return
    }
    
    // Comando: .studocu ayuda (o solo .studocu sin argumentos)
    if (args[0] === 'ayuda' || args.length === 0) {
      await sock.sendMessage(from, { 
        text: `📚 *Descargador de Studocu*\n\n` +
              `*¿Cómo descargar de Studocu?*\n\n` +
              `1️⃣ Abre el enlace de Studocu en tu navegador (Chrome/Edge)\n` +
              `2️⃣ Inicia sesión en Studocu\n` +
              `3️⃣ Haz scroll hasta abajo para cargar todas las páginas\n` +
              `4️⃣ Presiona Ctrl+P (o Cmd+P en Mac)\n` +
              `5️⃣ En "Destino" selecciona "Guardar como PDF"\n` +
              `6️⃣ En "Más opciones" activa "Gráficos de fondo"\n` +
              `7️⃣ Guarda el PDF y envíamelo por aquí\n\n` +
              `*Comandos:*\n` +
              `• .studocu - Este mensaje de ayuda\n` +
              `• .lista - Ver PDFs guardados\n` +
              `• .enviar <número> - Reenviar un PDF de la lista\n\n` +
              `📤 *Envía tu PDF ahora...*` 
      }, { quoted: msg })
      return
    }
    
    // Comando: .lista (ver PDFs guardados)
    if (texto === '.lista' || args[0] === 'lista') {
      const archivos = fs.readdirSync(PDFS_DIR).filter(f => f.endsWith('.pdf'))
      
      if (archivos.length === 0) {
        await sock.sendMessage(from, { 
          text: '📭 No hay PDFs guardados aún. Envía un PDF para guardarlo.' 
        }, { quoted: msg })
        return
      }
      
      let lista = `📚 *PDFs guardados (${archivos.length}):*\n\n`
      archivos.forEach((archivo, index) => {
        const stats = fs.statSync(path.join(PDFS_DIR, archivo))
        const sizeKB = (stats.size / 1024).toFixed(2)
        lista += `${index + 1}. ${archivo}\n   📦 ${sizeKB} KB\n\n`
      })
      
      lista += `*Responde con .enviar <número> para reenviar un PDF.*`
      
      await sock.sendMessage(from, { text: lista }, { quoted: msg })
      return
    }
    
    // Comando: .enviar <número> (reenviar PDF)
    if (args[0] === 'enviar' && args[1]) {
      const numero = parseInt(args[1])
      const archivos = fs.readdirSync(PDFS_DIR).filter(f => f.endsWith('.pdf'))
      
      if (numero < 1 || numero > archivos.length) {
        await sock.sendMessage(from, { 
          text: `❌ Número inválido. Usa .lista para ver los PDFs disponibles (1-${archivos.length}).` 
        }, { quoted: msg })
        return
      }
      
      const archivo = archivos[numero - 1]
      const filepath = path.join(PDFS_DIR, archivo)
      
      try {
        const stats = fs.statSync(filepath)
        const buffer = fs.readFileSync(filepath)
        
        await sock.sendMessage(from, { 
          document: buffer,
          fileName: archivo,
          mimetype: 'application/pdf',
          caption: `📄 ${archivo}\n📦 ${(stats.size / 1024).toFixed(2)} KB`
        }, { quoted: msg })
        
        await sock.sendMessage(from, { 
          text: `✅ PDF enviado: ${archivo}` 
        }, { quoted: msg })
        
      } catch (error) {
        console.error('❌ Error al enviar PDF:', error)
        await sock.sendMessage(from, { 
          text: '❌ Ocurrió un error al enviar el PDF.' 
        }, { quoted: msg })
      }
      return
    }
    
    // Comando: .eliminar <número> (eliminar PDF)
    if (args[0] === 'eliminar' && args[1]) {
      const numero = parseInt(args[1])
      const archivos = fs.readdirSync(PDFS_DIR).filter(f => f.endsWith('.pdf'))
      
      if (numero < 1 || numero > archivos.length) {
        await sock.sendMessage(from, { 
          text: `❌ Número inválido. Usa .lista para ver los PDFs disponibles (1-${archivos.length}).` 
        }, { quoted: msg })
        return
      }
      
      const archivo = archivos[numero - 1]
      const filepath = path.join(PDFS_DIR, archivo)
      
      try {
        fs.unlinkSync(filepath)
        await sock.sendMessage(from, { 
          text: `🗑️ PDF eliminado: ${archivo}` 
        }, { quoted: msg })
      } catch (error) {
        console.error('❌ Error al eliminar PDF:', error)
        await sock.sendMessage(from, { 
          text: '❌ Ocurrió un error al eliminar el PDF.' 
        }, { quoted: msg })
      }
      return
    }
    
    // Si no coincide con ningún subcomando, mostrar ayuda
    await sock.sendMessage(from, { 
      text: `⚠️ Comando no reconocido. Usa:\n\n` +
            `• .studocu - Ver instrucciones\n` +
            `• .lista - Ver PDFs guardados\n` +
            `• .enviar <número> - Reenviar PDF\n` +
            `• .eliminar <número> - Eliminar PDF` 
    }, { quoted: msg })
  }
}