export const brandText = {
  preview: ['Проверка маршрута', 'Route preview'],
  previewHint: [
    'Укажите название услуги. Проверка выполняется по сохранённой конфигурации бренда.',
    'Enter a service name to preview the saved brand routing rules.',
  ],
  name: ['Название услуги', 'Service name'],
  check: ['Проверить маршрут', 'Check route'],
  matched: ['Совпадение по услуге', 'Matched service'],
  fallback: ['Резервная очередь', 'Fallback queue'],
  project: ['Проект', 'Project'],
  queue: ['Очередь', 'Queue'],
  roles: ['Права по ролям', 'Role permissions'],
  project_admin: ['Администратор проекта', 'Project administrator'],
  agent: ['Специалист', 'Agent'],
  roleHint: [
    'Просмотр и изменение задаются независимо. Изменение без просмотра позволяет заменить скрытое значение. История обращений доступна только для чтения.',
    'View and edit are independent. Edit without view allows replacing hidden values. Request history is read-only.',
  ],
  custom: ['Персональные исключения', 'Individual overrides'],
  override: ['Назначить отдельно', 'Override'],
  customHint: [
    'Если поле назначено отдельно, действуют только выбранные для него разрешения. Чтобы запретить доступ, снимите обе отметки.',
    'An override replaces the role permissions for this field. Clear both permissions to deny access.',
  ],
  replace: ['Заменить скрытое значение', 'Replace hidden value'],
  hiddenHint: [
    'Предыдущее значение скрыто. При сохранении оно будет заменено целиком. Оставьте поле пустым, чтобы очистить его.',
    'The current value is hidden. Saving replaces it in full. Leave the field empty to clear it.',
  ],
  save: ['Сохранить', 'Save'],
  saved: ['Права на поля сохранены', 'Field permissions saved'],
} as const
