// plugins/bombing.js
import axios from 'axios';

export default {
  command: ['bomb', 'bom'],
  description: 'Envío masivo de mensajes a un número de WhatsApp (Bomber)',
  category: 'tools',
  usage: '.bomb <número> [cantidad] [delay_ms]',
  isOwner: false, // Cambia a true si quieres que solo tú puedas usarlo

  exec: async ({ sock, from, msg, args }) => {
    try {
      // Validar argumentos
      if (!args[0]) {
        return await sock.sendMessage(from, { 
          text: `*⚡ SOSI BOMBING ⚡*\n\n📌 Uso: .bomb <número> [cantidad] [delay]\n🔹 Ejemplo: .bomb 521234567890 50 1000\n\n📝 Notas:\n- Si no se especifica cantidad, usa 50.\n- Si no se especifica delay, usa 100ms.` 
        }, { quoted: msg });
      }

      const target = args[0].replace(/[^0-9]/g, ''); // Limpiar caracteres no numéricos
      let quantity = parseInt(args[1]) || 50; // Por defecto 50
      let delay = parseInt(args[2]) || 100;   // Por defecto 100ms

      // Limites de seguridad
      if (quantity > 100) quantity = 100;
      if (delay < 50) delay = 50;

      // Verificar formato internacional básico
      if (!target.startsWith('51') && !target.startsWith('52')) {
         // Asumimos que el usuario pone el código de país o el bot lo detecta
         // Para este ejemplo, pedimos formato completo si no tiene 51/52 al inicio
         // O simplemente lo enviamos tal cual.
      }

      // Mensaje de inicio
      const startMsg = `*🚀 Iniciando Bombing...*\n\n🎯 Objetivo: ${target}\n🔢 Cantidad: ${quantity}\n⏱️ Delay: ${delay}ms`;
      
      await sock.sendMessage(from, { text: startMsg }, { quoted: msg });

      // Lista de mensajes aleatorios para variar
      const messagesList = [
        "Hola", "¿Cómo estás?", "Oye", "Mira esto", "Jajaja", 
        "Si", "No", "Ok", "Gracias", "Porfa", 
        "Ayuda", "Urgente", "Atiende", "Respóndeme", "W"
      ];

      let successCount = 0;
      let failCount = 0;

      for (let i = 0; i < quantity; i++) {
        try {
          // Elegir mensaje aleatorio
          const randomMsg = messagesList[Math.floor(Math.random() * messagesList.length)];
          
          // Enviar mensaje (simulamos envío directo o usamos una API si tienes)
          // NOTA: Baileys permite enviar texto simple:
          await sock.sendMessage(`${