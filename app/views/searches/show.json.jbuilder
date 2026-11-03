account = Current.account
json.query @query
json.results do
  json.array!(
    @pages.map { |p| { kind: "page", title: p.display_title, path: account_page_path(account, p) } } +
    @tasks.map { |t| { kind: t.done? ? "task, done" : "task", title: t.title, path: account_task_path(account, t) } } +
    @projects.map { |p| { kind: "project", title: p.name, path: account_project_path(account, p) } } +
    @routines.map { |r| { kind: "routine", title: r.name, path: account_routine_path(account, r) } }
  ) { |row| json.merge! row }
end
