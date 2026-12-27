import { expect, test } from 'vite-plus/test'
import { createProject } from './github-project.mjs'

const statusNames = ['Backlog', 'Ready', 'In Progress', 'In Review', 'Blocked', 'Done']
const priorityNames = ['Critical', 'High', 'Medium', 'Low']

function option(name, id = `option-${name}`) {
  return { id, name, color: 'GRAY', description: '' }
}

function field(name, id, databaseId, options) {
  return {
    __typename: options ? 'ProjectV2SingleSelectField' : 'ProjectV2Field',
    id,
    name,
    databaseId,
    dataType: options ? 'SINGLE_SELECT' : 'TEXT',
    ...(options ? { options: options.map((name) => option(name)) } : {}),
  }
}

function createMock({
  projects,
  fields,
  repositories,
  views = [],
  items = [],
  issueById = {},
  failAt,
  paginate = false,
} = {}) {
  const state = {
    projects: projects ?? [
      {
        id: 'project-1',
        title: 'Aonida Development',
        number: 9,
        public: false,
        resourcePath: '/users/klnap/projects/9',
      },
    ],
    fields: fields ?? [
      { ...field('Title', 'field-title', 10), dataType: 'TITLE' },
      field('Status', 'field-status', 11, statusNames),
      field('Priority', 'field-priority', 12, priorityNames),
      field('Planning ID', 'field-planning', 13),
      { ...field('Labels', 'field-labels', 14), dataType: 'LABELS' },
      { ...field('Milestone', 'field-milestone', 15), dataType: 'MILESTONE' },
    ],
    repositories: repositories ?? [{ id: 'repo-id', nameWithOwner: 'klnap/aonida' }],
    views,
    items,
    issueById,
  }
  const calls = []
  const api = (endpoint, { method = 'GET', body } = {}) => {
    calls.push({ endpoint, method, body })
    if (failAt && endpoint === failAt) throw new Error('Resource not accessible by integration')
    if (endpoint !== 'graphql') {
      if (method !== 'POST') throw new Error(`Unexpected REST method ${method}`)
      const created = {
        id: state.views.length + 1,
        number: state.views.length + 1,
        name: body.name,
        layout: body.layout,
      }
      state.views.push({
        ...created,
        layout: { board: 'BOARD_LAYOUT', table: 'TABLE_LAYOUT', roadmap: 'ROADMAP_LAYOUT' }[
          body.layout
        ],
      })
      return created
    }

    const query = body.query
    const variables = body.variables ?? {}
    if (query.includes('query OwnerProjects')) {
      const page =
        paginate && variables.after === null
          ? { nodes: [], pageInfo: { hasNextPage: true, endCursor: 'projects-2' } }
          : { nodes: state.projects, pageInfo: { hasNextPage: false, endCursor: null } }
      return { data: { user: { id: 'user-id', login: 'klnap', databaseId: 42, projectsV2: page } } }
    }
    if (query.includes('query AonidaRepository')) {
      return { data: { repository: { id: 'repo-id', nameWithOwner: 'klnap/aonida' } } }
    }
    if (query.includes('query ProjectRepositories')) {
      const page =
        paginate && variables.after === null
          ? { nodes: [], pageInfo: { hasNextPage: true, endCursor: 'repositories-2' } }
          : { nodes: state.repositories, pageInfo: { hasNextPage: false, endCursor: null } }
      return { data: { node: { repositories: page } } }
    }
    if (query.includes('query ProjectFields')) {
      const page =
        paginate && variables.after === null
          ? {
              nodes: state.fields.slice(0, 1),
              pageInfo: { hasNextPage: true, endCursor: 'fields-2' },
            }
          : {
              nodes: variables.after ? state.fields.slice(1) : state.fields,
              pageInfo: { hasNextPage: false, endCursor: null },
            }
      return { data: { node: { fields: page } } }
    }
    if (query.includes('query ProjectViews')) {
      const page =
        paginate && variables.after === null
          ? {
              nodes: state.views.slice(0, 1),
              pageInfo: { hasNextPage: true, endCursor: 'views-2' },
            }
          : {
              nodes: variables.after ? state.views.slice(1) : state.views,
              pageInfo: { hasNextPage: false, endCursor: null },
            }
      return { data: { node: { views: page } } }
    }
    if (query.includes('query ProjectItems')) {
      const page =
        paginate && variables.after === null
          ? {
              nodes: state.items.slice(0, 1),
              pageInfo: { hasNextPage: true, endCursor: 'items-2' },
            }
          : {
              nodes: variables.after ? state.items.slice(1) : state.items,
              pageInfo: { hasNextPage: false, endCursor: null },
            }
      return { data: { node: { items: page } } }
    }
    if (query.includes('query AonidaIssue')) {
      return { data: { node: state.issueById[variables.id] } }
    }
    if (query.includes('query NewProjectItems')) {
      return { data: { node: { items: { nodes: [] } } } }
    }
    if (query.includes('mutation CreateProject(')) {
      const project = {
        id: 'project-created',
        title: 'Aonida Development',
        number: 10,
        public: false,
        resourcePath: '/users/klnap/projects/10',
      }
      state.projects = [project]
      return { data: { createProjectV2: { projectV2: project } } }
    }
    if (query.includes('mutation LinkProjectRepository')) {
      state.repositories.push({ id: variables.input.repositoryId, nameWithOwner: 'klnap/aonida' })
      return {
        data: { linkProjectV2ToRepository: { projectV2: { id: variables.input.projectId } } },
      }
    }
    if (query.includes('mutation CreateProjectField')) {
      const input = variables.input
      const created = field(
        input.name,
        `field-${input.name.toLowerCase().replaceAll(' ', '-')}`,
        20 + state.fields.length,
        input.singleSelectOptions?.map((item) => item.name),
      )
      if (input.dataType === 'TEXT') {
        created.dataType = 'TEXT'
        delete created.options
      }
      state.fields.push(created)
      return { data: { createProjectV2Field: { projectV2Field: created } } }
    }
    if (query.includes('mutation UpdateProjectFieldOptions')) {
      const target = state.fields.find((item) => item.id === variables.input.fieldId)
      target.options = variables.input.singleSelectOptions.map((item) => ({
        id: item.id ?? `option-${item.name}`,
        name: item.name,
        color: item.color,
        description: item.description,
      }))
      return { data: { updateProjectV2Field: { projectV2Field: target } } }
    }
    throw new Error(`Unhandled GraphQL mock operation: ${query.slice(0, 60)}`)
  }
  return { api, calls, state }
}

function issue(number, values = []) {
  return {
    id: `item-${number}`,
    content: {
      __typename: 'Issue',
      id: `issue-${number}`,
      number,
      repository: { nameWithOwner: 'klnap/aonida' },
    },
    fieldValues: { nodes: values, pageInfo: { hasNextPage: false, endCursor: null } },
  }
}

test('setup paginates project data, adds only missing native views, and is idempotent', () => {
  const existingViews = [{ id: 'view-backlog', name: 'Backlog', number: 1, layout: 'TABLE_LAYOUT' }]
  const { api, calls, state } = createMock({ views: existingViews, paginate: true })
  const project = createProject({ api })

  const first = project.setup()
  expect(first).toMatchObject({
    title: 'Aonida Development',
    number: 9,
    url: 'https://github.com/users/klnap/projects/9',
    repository: 'klnap/aonida',
  })
  expect(
    state.views.map(({ name }) => name).sort((left, right) => left.localeCompare(right)),
  ).toEqual(['Active Development', 'Backlog', 'Board', 'Roadmap'])
  const postsAfterFirst = calls.filter(
    (call) => call.method === 'POST' && call.endpoint !== 'graphql',
  ).length
  expect(postsAfterFirst).toBe(3)

  project.setup()
  expect(
    calls.filter((call) => call.method === 'POST' && call.endpoint !== 'graphql'),
  ).toHaveLength(postsAfterFirst)
  expect(calls.find((call) => call.body?.name === 'Board')?.body.vertical_group_by).toEqual([11])
  expect(calls.some((call) => call.body?.group_by?.includes(15))).toBe(true)
  expect(calls.some((call) => call.body?.filter?.includes('In Review'))).toBe(true)
})

test('fresh setup replaces default Todo with the exact Status options and creates exact fields once', () => {
  const { api, calls, state } = createMock({
    projects: [],
    fields: [
      field('Status', 'field-status', 11, ['Todo', 'In Progress', 'Done']),
      field('Priority', 'field-priority', 12, ['P0', 'P1', 'P2', 'P3']),
    ],
  })
  const project = createProject({ api })
  project.setup()

  expect(
    state.fields.find(({ name }) => name === 'Status').options.map(({ name }) => name),
  ).toEqual(statusNames)
  expect(
    state.fields.find(({ name }) => name === 'Priority').options.map(({ name }) => name),
  ).toEqual(priorityNames)
  expect(state.fields.find(({ name }) => name === 'Planning ID').dataType).toBe('TEXT')
  const fieldMutations = calls.filter((call) =>
    /mutation (CreateProjectField|UpdateProjectFieldOptions)/.test(call.body?.query ?? ''),
  ).length
  const viewPosts = calls.filter(
    (call) => call.method === 'POST' && call.endpoint !== 'graphql',
  ).length

  project.setup()
  expect(
    calls.filter((call) =>
      /mutation (CreateProjectField|UpdateProjectFieldOptions)/.test(call.body?.query ?? ''),
    ),
  ).toHaveLength(fieldMutations)
  expect(
    calls.filter((call) => call.method === 'POST' && call.endpoint !== 'graphql'),
  ).toHaveLength(viewPosts)
})

test('setup preserves custom select options on an existing project while adding required options', () => {
  const { api, state } = createMock({
    fields: [
      field('Status', 'field-status', 11, ['Custom', 'In Progress']),
      field('Priority', 'field-priority', 12, priorityNames),
      field('Planning ID', 'field-planning', 13),
    ],
  })
  createProject({ api }).setup()
  expect(
    state.fields.find(({ name }) => name === 'Status').options.map(({ name }) => name),
  ).toEqual(['Custom', 'In Progress', 'Backlog', 'Ready', 'In Review', 'Blocked', 'Done'])
})

test('list paginates project and item connections with field values batched on each item and performs no writes', () => {
  const items = [
    issue(8, [
      { field: { name: 'Status' }, name: 'Blocked' },
      { field: { name: 'Priority' }, name: 'Critical' },
      { field: { name: 'Planning ID' }, text: 'DX-8' },
    ]),
    issue(4, [
      { field: { name: 'Status' }, name: 'Ready' },
      { field: { name: 'Priority' }, name: 'Low' },
      { field: { name: 'Planning ID' }, text: 'DX-4' },
    ]),
  ]
  const { api, calls } = createMock({ paginate: true, items })
  const result = createProject({ api }).list()
  expect(result.map(({ number }) => number)).toEqual([4, 8])
  expect(result[0]).toMatchObject({ planningId: 'DX-4', status: 'Ready', priority: 'Low' })
  expect(calls.some((call) => call.method !== 'GET' && call.endpoint !== 'graphql')).toBe(false)
  expect(calls.some((call) => /mutation\s/.test(call.body?.query ?? ''))).toBe(false)
  expect(calls.filter((call) => call.body?.query?.includes('query ProjectItems'))).toHaveLength(2)
  expect(calls.some((call) => call.body?.query?.includes('ProjectItemFieldValues'))).toBe(false)
})

test('set updates only Status on an existing item and reads back unchanged Priority and Planning ID', () => {
  const { api, state } = createMock({
    issueById: {
      'issue-node': { number: 2, repository: { nameWithOwner: 'klnap/aonida' } },
    },
    items: [
      issue(2, [
        { field: { name: 'Status' }, name: 'Backlog' },
        { field: { name: 'Priority' }, name: 'Critical' },
        { field: { name: 'Planning ID' }, text: 'DX-2' },
      ]),
    ],
  })
  state.items[0].content.id = 'issue-node'
  const original = api
  const wrappedApi = (endpoint, options = {}) => {
    if (endpoint === 'graphql' && options.body.query.includes('mutation UpdateProjectItemField')) {
      const input = options.body.variables.input
      const field = state.fields.find(({ id }) => id === input.fieldId)
      const currentItem = state.items[0]
      const values = currentItem.fieldValues.nodes
      const existing = values.findIndex((value) => value.field?.name === field.name)
      let updated
      if ('singleSelectOptionId' in input.value) {
        const option = field.options.find(({ id }) => id === input.value.singleSelectOptionId)
        updated = { field: { name: field.name }, name: option.name, optionId: option.id }
      } else updated = { field: { name: field.name }, text: input.value.text }
      if (existing < 0) values.push(updated)
      else values[existing] = updated
      return {
        data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: currentItem.id } } },
      }
    }
    return original(endpoint, options)
  }
  const result = createProject({ api: wrappedApi }).set({
    number: 2,
    nodeId: 'issue-node',
    expectedStatus: 'Backlog',
    status: 'In Progress',
  })
  expect(result).toMatchObject({
    number: 2,
    status: 'In Progress',
    priority: 'Critical',
    planningId: 'DX-2',
  })
  expect(state.items).toHaveLength(1)
  expect(
    state.items[0].fieldValues.nodes.filter(({ field }) => field.name === 'Status'),
  ).toHaveLength(1)
  expect(state.issueById['issue-node'].number).toBe(2)
})

test('set refuses an issue ID belonging to another repository before creating a project item', () => {
  const { api, calls } = createMock({
    issueById: {
      'foreign-issue': { number: 3, repository: { nameWithOwner: 'someone/else' } },
    },
  })
  expect(() =>
    createProject({ api }).set({ number: 3, nodeId: 'foreign-issue', status: 'Ready' }),
  ).toThrow('is not klnap/aonida#3')
  expect(calls.some((call) => call.body?.query?.includes('mutation AddProjectItem'))).toBe(false)
})

test('set refuses missing project items, stale expected status, and non-status field changes', () => {
  const missing = createMock({
    issueById: {
      'issue-node': { number: 2, repository: { nameWithOwner: 'klnap/aonida' } },
    },
  })
  expect(() =>
    createProject({ api: missing.api }).set({
      number: 2,
      nodeId: 'issue-node',
      status: 'Ready',
    }),
  ).toThrow('must already exist exactly once')
  expect(missing.calls.some((call) => /mutation\s/.test(call.body?.query ?? ''))).toBe(false)

  const stale = createMock({
    issueById: { 'issue-node': { number: 2, repository: { nameWithOwner: 'klnap/aonida' } } },
    items: [issue(2, [{ field: { name: 'Status' }, name: 'Blocked' }])],
  })
  stale.state.items[0].content.id = 'issue-node'
  expect(() =>
    createProject({ api: stale.api }).set({
      number: 2,
      nodeId: 'issue-node',
      status: 'Done',
      expectedStatus: 'Ready',
    }),
  ).toThrow('status changed from expected Ready to Blocked')
  expect(stale.calls.some((call) => /mutation\s/.test(call.body?.query ?? ''))).toBe(false)

  expect(() =>
    createProject({ api: missing.api }).set({
      number: 2,
      nodeId: 'issue-node',
      status: 'Ready',
      priority: 'High',
    }),
  ).toThrow('set supports Status only')
})

test('list detects a mismatched field type without changing the project', () => {
  const fields = [
    { ...field('Status', 'status', 11), dataType: 'TEXT' },
    field('Priority', 'priority', 12, priorityNames),
    field('Planning ID', 'planning', 13),
  ]
  const { api, calls } = createMock({ fields })
  expect(() => createProject({ api }).list()).toThrow(
    'Status has type TEXT, expected SINGLE_SELECT',
  )
  expect(calls.some((call) => /mutation\s/.test(call.body?.query ?? ''))).toBe(false)
})

test('setup detects duplicate projects and leaves visibility untouched', () => {
  const duplicate = { id: 'project-2', title: 'Aonida Development', number: 10, public: false }
  const { api } = createMock({
    projects: [
      { id: 'project-1', title: 'Aonida Development', number: 9, public: false },
      duplicate,
    ],
  })
  expect(() => createProject({ api }).setup()).toThrow('Multiple GitHub projects')

  const publicProject = createMock({
    projects: [{ id: 'project-1', title: 'Aonida Development', number: 9, public: true }],
  })
  expect(() => createProject({ api: publicProject.api }).setup()).toThrow(
    'visibility was left unchanged',
  )
  expect(publicProject.calls.some((call) => /mutation\s/.test(call.body?.query ?? ''))).toBe(false)
})

test('GraphQL and REST permission failures are surfaced without fallback mutations', () => {
  const graphFailure = createMock({ failAt: 'graphql' })
  expect(() => createProject({ api: graphFailure.api }).setup()).toThrow('Resource not accessible')
  const restFailure = createMock({ failAt: '/users/42/projectsV2/9/views' })
  expect(() => createProject({ api: restFailure.api }).setup()).toThrow('Resource not accessible')
})
