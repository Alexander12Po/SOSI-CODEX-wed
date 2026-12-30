const B = await import('@whiskeysockets/baileys')
const IM = B.proto.Message.InteractiveMessage
const h = IM.Header.create({ title: 'T', hasMediaAttachment: true, imageMessage: { type: 'hero', file: { asset_url: 'KEY' }, id: 'hero_sosi' } })
console.log('Header con imagen OK. campos:', Object.keys(h.toJSON()))
const msg = B.generateWAMessageFromContent('x@s.whatsapp.net', { viewOnceMessage: { message: { interactiveMessage: IM.create({ header: h, body: IM.Body.create({ text: 'b' }), nativeFlowMessage: IM.NativeFlowMessage.create({ buttons: [{ name: 'quick_reply', buttonParamsJson: '{}' }] }) }) } } }, { userJid: 'y@s.whatsapp.net' })
console.log('generateWAMessageFromContent OK, key.id:', msg.key.id)
console.log('header.imageMessage en payload:', !!msg.message.viewOnceMessage.message.interactiveMessage.header.imageMessage)
