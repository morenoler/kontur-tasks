import { chatAnswer, localChat } from './ollama.js'

// A deterministic test peer receives only the worker's HTTP request. It
// cannot read or change the database and never forwards a prompt.
export function browserChat() {
  return localChat((packet, res) => {
    const input = JSON.parse(packet.messages[1].content)
    switch (input.mode) {
      case 'PORTAL': {
        const article = input.articles[0]
        return chatAnswer({ ref: article.ref, quote: article.text })
      }
      case 'NOTES': {
        const type = input.types.find((item: { level: number }) => item.level === 0)
        return chatAnswer({
          actions: [
            'Проверить адрес',
            'Запросить договор',
            'Добавить регион',
            'Подключить оплату',
            'Проверить уведомления',
          ].map((summary, i) => ({
            kind: 'CREATE',
            ref: 'N' + (i + 1),
            type_ref: type?.ref,
            parent_ref: null,
            fields: { summary, description: 'Уточнить детали подключения' },
            missing: ['Исполнитель'],
          })),
        })
      }
      case 'EDITOR':
        return chatAnswer({ variants: ['Открыть настройки заказа', 'Внести изменения в заказ'] })
      case 'SEARCH':
        return chatAnswer({
          join: 'AND',
          conditions: [{ field: 'summary', operator: '~', value: 'заказ' }],
          ambiguities: ['Проверить период'],
        })
      case 'AGENT':
        return chatAnswer({
          actions: input.issues.map((i: { ref: string }, n: number) => ({
            kind: 'UPDATE',
            issue: i.ref,
            fields: { summary: 'Уточнить заказ ' + (n + 1) },
          })),
        })
      case 'SUMMARY': {
        const fact = input.issues[0]?.facts[0]
        return chatAnswer({
          selections: fact ? [{ ref: fact.ref, quote: fact.value }] : [],
          insufficient: !fact,
        })
      }
      default:
        return res.writeHead(503).end()
    }
  })
}
