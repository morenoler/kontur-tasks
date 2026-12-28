export const convertText = {
  change: ['Изменить тип', 'Change type'],
  title: ['Изменить тип задачи', 'Change issue type'],
  type: ['Новый тип', 'New type'],
  parent: ['Ключ родительской задачи', 'Parent issue key'],
  choose: ['Выберите статус', 'Select status'],
  status: ['Статус после преобразования', 'Status after conversion'],
  check: ['Проверить изменения', 'Review changes'],
  confirm: ['Подтвердить преобразование', 'Confirm conversion'],
  back: ['Назад к полям', 'Back to fields'],
  intro: [
    'Номер, описание, комментарии и вложения сохранятся.',
    'The key, description, comments and attachments will be kept.',
  ],
  invalidChildren: [
    'Новый тип не допускает текущую иерархию. Сначала переназначьте дочерние задачи.',
    'The new issue type does not support this hierarchy. Reparent the children first.',
  ],
  invalidStatus: [
    'Для этого типа нет подходящего статуса. Проверьте рабочий процесс.',
    'No compatible status is available. Check the workflow.',
  ],
  invalidAssignee: [
    'Исполнитель не сможет открыть задачу. Измените назначение.',
    'The assignee would lose access. Change the assignment.',
  ],
  missingStatus: ['Выберите статус нового процесса.', 'Select a status from the new workflow.'],
  standard: ['Самостоятельная задача', 'Standalone issue'],
  preview: ['Предпросмотр преобразования', 'Conversion preview'],
  hidden: [
    'Эти поля скроются. Значения сохранятся до возврата к подходящему типу.',
    'These fields will be hidden. Their values will be kept until you switch to a compatible type.',
  ],
  visibility: [
    'Изменится доступ. Задача унаследует уровень видимости родителя.',
    'Access will change. The issue will inherit its parent’s visibility.',
  ],
  preserved: ['Сохранится текущий уровень доступа.', 'The current access level will be kept.'],
  changed: [
    'Данные или права изменились. Проверьте актуальные значения и повторите предпросмотр.',
    'The data or permissions changed. Review the current values and preview again.',
  ],
  done: ['Тип задачи изменён', 'Issue type changed'],
  placement: ['Размещение в спринте', 'Sprint placement'],
  BACKLOG: ['Оставить в бэклоге', 'Leave in the backlog'],
  SAME: ['Включить в спринт прежнего родителя', 'Join the previous parent’s sprint'],
  INHERIT: [
    'Принять размещение родителя и снять отдельное назначение',
    'Inherit the parent’s placement and end any direct assignment',
  ],
  REMOVE: ['Исключить из текущего спринта', 'Remove from the current sprint'],
  detached: ['Связь с прежним родителем будет снята.', 'The link to the previous parent will be removed.'],
} as const
