const { nvidiaChat } = require('./nvidiaService');
const { requestModelDocument } = require('./ollamaDocumentService');

function imageMime(buffer) {
  if (buffer[0] === 0x89 && buffer[1] === 0x50) return 'image/png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return 'image/jpeg';
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

async function requestNvidiaDocument(kind, input = {}, { chat = nvidiaChat, timeoutMs = 60000 } = {}) {
  if (input.image && !imageMime(input.image)) return null;
  return requestModelDocument(kind, input, {
    timeoutMs,
    chat: async (messages, options) => chat(messages.map(message => {
      if (!message.images?.length) return message;
      const mime = imageMime(input.image);
      return { role: message.role, content: [
        { type: 'text', text: message.content },
        ...message.images.map(image => ({ type: 'image_url', image_url: { url: `data:${mime};base64,${image}` } }))
      ] };
    }), options)
  });
}

module.exports = { requestNvidiaDocument };
