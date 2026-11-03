class InboxController < ApplicationController
  before_action :require_account

  def show
    @tasks = Current.account.tasks.roots.inbox.includes(:project, :tags, :subtasks).ordered
    @projects = Current.account.projects.active.ordered
    @task = Task.new
  end
end
