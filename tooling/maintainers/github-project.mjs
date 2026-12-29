const OWNER = 'klnap'
const REPOSITORY = 'aonida'
const PROJECT_NUMBER = 3
const TITLE = 'GitHub Project #' + PROJECT_NUMBER
const STATUS_OPTIONS = ['Backlog', 'Ready', 'In Progress', 'In Review', 'Blocked', 'Done']
const PRIORITY_OPTIONS = ['Critical', 'High', 'Medium', 'Low']
const SELECT_COLORS = {
  Backlog: 'GRAY',
  Ready: 'BLUE',
  'In Progress': 'YELLOW',
  'In Review': 'PURPLE',
  Blocked: 'RED',
  Done: 'GREEN',
  Critical: 'RED',
  High: 'ORANGE',
  Medium: 'YELLOW',
  Low: 'GREEN',
}
const REQUIRED_FIELDS = [
  { name: 'Status', dataType: 'SINGLE_SELECT', options: STATUS_OPTIONS },
  { name: 'Priority', dataType: 'SINGLE_SELECT', options: PRIORITY_OPTIONS },
  { name: 'Planning ID', dataType: 'TEXT' },
]

function graph(api, query, variables = {}) {
  const result = api('graphql', { method: 'POST', body: { query, variables } })
  if (result?.errors?.length) {
    throw new Error(result.errors.map((error) => error.message ?? String(error)).join('; '))
  }
  if (!result?.data) throw new Error('GitHub GraphQL response is missing data')
  return result.data
}

function connectionNodes(connection) {
  if (!connection?.nodes || !connection?.pageInfo) {
    throw new Error('GitHub GraphQL response is missing a paginated connection')
  }
  return connection.nodes
}

function* pages(fetchPage) {
  let after = null
  do {
    const connection = fetchPage(after)
    yield* connectionNodes(connection)
    const previous = after
    after = connection.pageInfo.hasNextPage ? connection.pageInfo.endCursor : null
    if (connection.pageInfo.hasNextPage && (!after || after === previous)) {
      throw new Error('GitHub GraphQL pagination is missing endCursor')
    }
  } while (after)
}

function optionsFor(names) {
  return names.map((name) => ({
    name,
    color: SELECT_COLORS[name],
    description: '',
  }))
}

function requireNodeId(value, label) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`GitHub response is missing ${label}`)
  }
  return value
}

export function createProject({ api }) {
  if (typeof api !== 'function')
    throw new TypeError('api must be a synchronous GitHub API function')
  let cachedConfig

  function getOwnerAndProject() {
    let owner
    const projects = [
      ...pages((after) => {
        const current = graph(
          api,
          `query OwnerProjects($login: String!, $after: String) {
          user(login: $login) {
            id login databaseId
            projectsV2(first: 100, after: $after) {
              nodes { id title number public resourcePath }
              pageInfo { hasNextPage endCursor }
            }
          }
        }`,
          { login: OWNER, after },
        ).user
        if (current?.login?.toLowerCase() !== OWNER || (owner && owner.id !== current.id))
          throw new Error('GitHub project owner unavailable or changed')
        owner = current
        return owner.projectsV2
      }),
    ]
    const matches = projects.filter((project) => project.number === PROJECT_NUMBER)
    if (matches.length > 1) throw new Error(`Multiple GitHub projects match ${TITLE}`)
    return { owner, project: matches[0] }
  }

  function getRepository() {
    const repository = graph(
      api,
      `query AonidaRepository($owner: String!, $name: String!) {
        repository(owner: $owner, name: $name) { id nameWithOwner }
      }`,
      { owner: OWNER, name: REPOSITORY },
    ).repository
    if (!repository || repository.nameWithOwner.toLowerCase() !== `${OWNER}/${REPOSITORY}`) {
      throw new Error(`GitHub repository ${OWNER}/${REPOSITORY} was not found or is inaccessible`)
    }
    return repository
  }

  function getProjectRepositories(projectId) {
    return [
      ...pages((after) => {
        const project = graph(
          api,
          `query ProjectRepositories($projectId: ID!, $after: String) {
          node(id: $projectId) {
            ... on ProjectV2 {
              repositories(first: 100, after: $after) {
                nodes { id nameWithOwner }
                pageInfo { hasNextPage endCursor }
              }
            }
          }
        }`,
          { projectId, after },
        ).node
        if (!project) throw new Error('GitHub project is inaccessible')
        return project.repositories
      }),
    ]
  }

  function getFields(projectId) {
    return [
      ...pages((after) => {
        const project = graph(
          api,
          `query ProjectFields($projectId: ID!, $after: String) {
          node(id: $projectId) {
            ... on ProjectV2 {
              fields(first: 100, after: $after) {
                nodes {
                  __typename
                  ... on ProjectV2FieldCommon { id name dataType }
                  ... on ProjectV2Field { databaseId }
                  ... on ProjectV2SingleSelectField {
                    databaseId options { id name color description }
                  }
                }
                pageInfo { hasNextPage endCursor }
              }
            }
          }
        }`,
          { projectId, after },
        ).node
        if (!project) throw new Error('GitHub project is inaccessible')
        return project.fields
      }),
    ]
  }

  function ensureFields(projectId, { repair = true } = {}) {
    let fields = getFields(projectId)
    const result = {}
    for (const required of REQUIRED_FIELDS) {
      const matches = fields.filter((field) => field.name === required.name)
      if (matches.length > 1)
        throw new Error(`GitHub project has duplicate ${required.name} fields`)
      let field = matches[0]
      if (!field && !repair) {
        throw new Error(`GitHub project is missing the ${required.name} field`)
      }
      if (!field) {
        const created = graph(
          api,
          `mutation CreateProjectField($input: CreateProjectV2FieldInput!) {
            createProjectV2Field(input: $input) {
              projectV2Field {
                __typename
                ... on ProjectV2FieldCommon { id name dataType }
                ... on ProjectV2Field { databaseId }
                ... on ProjectV2SingleSelectField {
                  databaseId options { id name color description }
                }
              }
            }
          }`,
          {
            input: {
              projectId,
              name: required.name,
              dataType: required.dataType,
              ...(required.options ? { singleSelectOptions: optionsFor(required.options) } : {}),
            },
          },
        ).createProjectV2Field?.projectV2Field
        if (!created) throw new Error(`GitHub did not create the ${required.name} field`)
        field = created
        fields = [...fields, field]
      }
      const expectedType =
        required.dataType === 'TEXT' ? 'ProjectV2Field' : 'ProjectV2SingleSelectField'
      if (field.dataType !== required.dataType || field.__typename !== expectedType) {
        throw new Error(
          `GitHub project field ${required.name} has type ${field.dataType ?? field.__typename}, expected ${required.dataType}`,
        )
      }
      if (required.options) {
        const existing = field.options ?? []
        const existingNames = new Set(existing.map((option) => option.name))
        const missing = required.options.filter((name) => !existingNames.has(name))
        if (missing.length) {
          if (!repair)
            throw new Error(`GitHub project field ${required.name} is missing required options`)
          const singleSelectOptions = [
            ...existing.map(({ id, name, color, description }) => ({
              id,
              name,
              color,
              description,
            })),
            ...optionsFor(missing),
          ]
          const updated = graph(
            api,
            `mutation UpdateProjectFieldOptions($input: UpdateProjectV2FieldInput!) {
              updateProjectV2Field(input: $input) {
                projectV2Field {
                  __typename
                  ... on ProjectV2FieldCommon { id name dataType }
                  ... on ProjectV2Field { databaseId }
                  ... on ProjectV2SingleSelectField {
                    databaseId options { id name color description }
                  }
                }
              }
            }`,
            { input: { fieldId: field.id, singleSelectOptions } },
          ).updateProjectV2Field?.projectV2Field
          if (!updated) throw new Error(`GitHub did not update options for ${required.name}`)
          field = updated
          fields = fields.map((item) => (item.id === field.id ? field : item))
        }
        const names = new Set((field.options ?? []).map((option) => option.name))
        if (required.options.some((name) => !names.has(name))) {
          throw new Error(`GitHub project is missing required ${required.name} options`)
        }
      }
      result[required.name] = field
    }
    return { ...Object.fromEntries(fields.map((field) => [field.name, field])), ...result }
  }

  function getViews(projectId) {
    return [
      ...pages((after) => {
        const project = graph(
          api,
          `query ProjectViews($projectId: ID!, $after: String) {
          node(id: $projectId) {
            ... on ProjectV2 {
              views(first: 100, after: $after) {
                nodes { id name number layout filter }
                pageInfo { hasNextPage endCursor }
              }
            }
          }
        }`,
          { projectId, after },
        ).node
        if (!project) throw new Error('GitHub project is inaccessible')
        return project.views
      }),
    ]
  }

  function ensureViews(projectId, fields) {
    const views = getViews(projectId)
    const required = {
      'Epic overview': 'is:issue no:parent-issue',
      'Ready queue': 'is:open status:Ready has:parent-issue',
      'Active implementations': 'is:open status:"In Progress" has:parent-issue',
      'Review and integration': 'status:"In Review"',
      'Blocked work': 'status:Blocked',
      Backlog: 'status:Backlog',
      Completed: 'is:closed status:Done',
    }
    const visibleFieldIds = [
      'Title',
      'Status',
      'Priority',
      'Parent issue',
      'Sub-issues progress',
      'Linked pull requests',
      'Planning ID',
      'Next',
    ].flatMap((name) => (fields[name] ? [fields[name].id] : []))
    for (const [name, filter] of Object.entries(required)) {
      const matches = views.filter((view) => view.name === name)
      if (matches.length > 1) throw Error('Duplicate execution view')
      if (matches.length) {
        if (matches[0].filter !== filter || matches[0].layout !== 'TABLE_LAYOUT')
          throw Error('Reconcile existing execution view before setup')
        continue
      }
      const { id } = graph(
        api,
        `mutation CreateView($input: CreateProjectV2ViewInput!) {
          createProjectV2View(input:$input) { projectV2View { id } }
        }`,
        { input: { projectId, name, layout: 'TABLE_LAYOUT', configuration: { visibleFieldIds } } },
      ).createProjectV2View.projectV2View
      graph(
        api,
        `mutation FilterView($input: UpdateProjectV2ViewInput!) {
        updateProjectV2View(input:$input) { projectV2View { id filter } }
      }`,
        { input: { viewId: requireNodeId(id, 'view ID'), filter } },
      )
    }
    const after = getViews(projectId)
    for (const [name, filter] of Object.entries(required)) {
      if (
        !after.some(
          (view) => view.name === name && view.filter === filter && view.layout === 'TABLE_LAYOUT',
        )
      )
        throw Error('Incomplete execution view readback')
    }
    return after
  }

  function getProjectConfiguration({ repair = false, refresh = false } = {}) {
    if (cachedConfig && !refresh) return cachedConfig
    const { owner, project: foundProject } = getOwnerAndProject()
    const repository = getRepository()
    const project = foundProject
    if (!project) throw new Error(`${TITLE} is inaccessible. Refusing to provision a replacement.`)
    if (project.public !== false) {
      throw new Error(
        `GitHub project ${TITLE} is public or its visibility is unknown. Its visibility was left unchanged.`,
      )
    }
    const projectId = requireNodeId(project.id, 'project node ID')
    const repositories = getProjectRepositories(projectId)
    if (!repositories.some((item) => item.id === repository.id)) {
      if (!repair)
        throw new Error(`GitHub project ${TITLE} is not linked to ${OWNER}/${REPOSITORY}`)
      graph(
        api,
        `mutation LinkProjectRepository($input: LinkProjectV2ToRepositoryInput!) {
          linkProjectV2ToRepository(input: $input) { projectV2 { id } }
        }`,
        { input: { projectId, repositoryId: repository.id } },
      )
    }
    const fields = ensureFields(projectId, { repair })
    const views = repair ? ensureViews(projectId, fields) : undefined
    cachedConfig = { owner, project, projectId, repository, fields, views }
    return cachedConfig
  }

  function getItems(projectId, repositoryName) {
    const items = [
      ...pages((after) => {
        const project = graph(
          api,
          `query ProjectItems($projectId: ID!, $after: String) {
          node(id: $projectId) {
            ... on ProjectV2 {
              items(first: 100, after: $after) {
                nodes {
                  id isArchived
                  content { __typename ... on Issue { id number repository { nameWithOwner } } }
                  fieldValues(first: 100) {
                    nodes {
                      __typename
                      ... on ProjectV2ItemFieldSingleSelectValue {
                        name optionId field { ... on ProjectV2FieldCommon { name } }
                      }
                      ... on ProjectV2ItemFieldTextValue {
                        text field { ... on ProjectV2FieldCommon { name } }
                      }
                    }
                    pageInfo { hasNextPage endCursor }
                  }
                }
                pageInfo { hasNextPage endCursor }
              }
            }
          }
        }`,
          { projectId, after },
        ).node
        if (!project) throw new Error('GitHub project is inaccessible')
        return project.items
      }),
    ]
    if (items.some((item) => !item?.content || item.content.__typename === 'REDACTED'))
      throw Error('Incomplete project item visibility')
    const issues = items.filter(
      (item) =>
        !item.isArchived &&
        item.content?.__typename === 'Issue' &&
        item.content.repository?.nameWithOwner.toLowerCase() === repositoryName.toLowerCase(),
    )
    for (const item of issues) {
      if (item.fieldValues?.pageInfo?.hasNextPage) {
        throw new Error(
          `GitHub project item ${item.id} has more than 100 field values; refusing incomplete readback`,
        )
      }
    }
    const numbers = new Set()
    for (const item of issues) {
      if (numbers.has(item.content.number)) {
        throw new Error(`Issue #${item.content.number} appears more than once in ${TITLE}`)
      }
      numbers.add(item.content.number)
    }
    return issues.map((item) => ({ ...item, values: item.fieldValues?.nodes ?? [] }))
  }

  function publicItem(item) {
    const values = new Map(item.values.map((value) => [value.field?.name, value]))
    return {
      number: item.content.number,
      planningId: values.get('Planning ID')?.text ?? null,
      status: values.get('Status')?.name ?? null,
      priority: values.get('Priority')?.name ?? null,
      nodeId: item.content.id,
      itemId: item.id,
      approvedAfterDependencies:
        values.get('Next')?.text?.startsWith('Approved after native blockers.') === true,
    }
  }

  function list() {
    const { projectId, repository } = getProjectConfiguration()
    return getItems(projectId, repository.nameWithOwner)
      .map(publicItem)
      .sort((left, right) => left.number - right.number)
  }

  function set({
    number,
    nodeId,
    status,
    expectedStatus,
    expectedItem,
    planningId,
    priority,
  } = {}) {
    if (!Number.isInteger(number) || number < 1)
      throw new TypeError('number must be a positive issue number')
    requireNodeId(nodeId, 'issue node ID')
    if (planningId !== undefined || priority !== undefined) {
      throw new TypeError('set supports Status only; Planning ID and Priority are preserved')
    }
    if (!STATUS_OPTIONS.includes(status)) {
      throw new TypeError(`status must be one of ${STATUS_OPTIONS.join(', ')}`)
    }
    if (
      expectedStatus !== undefined &&
      expectedStatus !== null &&
      !STATUS_OPTIONS.includes(expectedStatus)
    ) {
      throw new TypeError(`expectedStatus must be null or one of ${STATUS_OPTIONS.join(', ')}`)
    }
    const issue = graph(
      api,
      `query AonidaIssue($id: ID!) {
        node(id: $id) {
          ... on Issue { number repository { nameWithOwner } }
        }
      }`,
      { id: nodeId },
    ).node
    if (
      issue?.number !== number ||
      issue.repository?.nameWithOwner.toLowerCase() !== `${OWNER}/${REPOSITORY}`
    ) {
      throw new Error(`Issue node ${nodeId} is not ${OWNER}/${REPOSITORY}#${number}`)
    }
    const config = getProjectConfiguration()
    const matches = getItems(config.projectId, config.repository.nameWithOwner).filter(
      (item) => item.content.number === number,
    )
    if (matches.length !== 1) {
      throw new Error(`Issue #${number} must already exist exactly once in ${TITLE}`)
    }
    const item = matches[0]
    if (item.content.id !== nodeId) {
      throw new Error(`GitHub project item for issue #${number} has a different node ID`)
    }
    const current = publicItem(item)
    if (
      expectedItem &&
      ['itemId', 'planningId', 'priority', 'approvedAfterDependencies'].some(
        (key) => expectedItem[key] !== current[key],
      )
    )
      throw Error('Project approval or card identity changed')
    const currentValues = new Map(item.values.map((value) => [value.field?.name, value]))
    const currentStatus = currentValues.get('Status')?.name ?? null
    if (expectedStatus !== undefined && currentStatus !== expectedStatus) {
      throw new Error(
        `Issue #${number} status changed from expected ${expectedStatus ?? 'unset'} to ${currentStatus ?? 'unset'}`,
      )
    }
    if (currentStatus !== status) {
      const field = config.fields.Status
      const option = field.options.find((entry) => entry.name === status)
      if (!option) throw new Error(`GitHub project field Status is missing option ${status}`)
      graph(
        api,
        `mutation UpdateProjectItemField($input: UpdateProjectV2ItemFieldValueInput!) {
          updateProjectV2ItemFieldValue(input: $input) { projectV2Item { id } }
        }`,
        {
          input: {
            projectId: config.projectId,
            itemId: item.id,
            fieldId: field.id,
            value: { singleSelectOptionId: option.id },
          },
        },
      )
    }
    const readback = list().find((entry) => entry.number === number)
    if (!readback) throw new Error(`GitHub readback did not find issue #${number}`)
    if (readback.itemId !== item.id || readback.status !== status) {
      throw new Error(`GitHub readback mismatch for issue #${number} Status`)
    }
    if (
      readback.priority !== (currentValues.get('Priority')?.name ?? null) ||
      readback.planningId !== (currentValues.get('Planning ID')?.text ?? null)
    ) {
      throw new Error(`GitHub readback changed preserved fields for issue #${number}`)
    }
    return readback
  }

  function setup() {
    const config = getProjectConfiguration({ repair: true, refresh: true })
    const projectPath =
      config.project.resourcePath ?? `/users/${OWNER}/projects/${config.project.number}`
    return {
      id: config.projectId,
      title: config.project.title,
      number: config.project.number,
      url: new URL(projectPath, 'https://github.com').href,
      repository: config.repository.nameWithOwner,
      fields: Object.fromEntries(REQUIRED_FIELDS.map(({ name }) => [name, config.fields[name].id])),
      views: config.views,
    }
  }

  return { setup, list, set }
}
