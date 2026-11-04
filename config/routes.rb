Rails.application.routes.draw do
  get "up" => "rails/health#show", as: :rails_health_check

  # Sign in and sign up share one screen.
  resource :session, only: %i[new create destroy] do
    scope module: :sessions do
      resource :magic_link, only: %i[new create]
      get "magic_link/:code", to: "magic_links#show", as: :magic_link_code
      resource :github, only: %i[create show destroy] do
        get :start
      end
      post "passkey/options", to: "passkeys#options", as: :passkey_options
      resource :passkey, only: :create
    end
  end

  resource :profile, only: %i[new create]
  resources :accounts, only: %i[index new create]
  get "capture", to: "captures#shared"

  # Provider callbacks and inbound webhooks carry no account in the URL.
  namespace :integrations do
    get ":provider/callback", to: "callbacks#show", as: :callback
    get ":provider/start", to: "starts#show", as: :start
    post "slack/events", to: "slack_events#create"
    post "slack/commands", to: "slack_events#command"
    post "google_calendar/notifications", to: "google_notifications#create"
    post "todoist/webhooks", to: "todoist_webhooks#create"
  end

  scope ":account_id", as: :account do
    get "/", to: "starts#show", as: :root
    get "start", to: "starts#show", as: :start
    get "app", to: "app#show", as: :app
    delete "/", to: "accounts#destroy", as: :delete

    resource :onboarding, only: %i[show update]

    get "today", to: "today#show"
    get "inbox", to: "inbox#show"
    get "calendar", to: "calendar#show"
    get "report", to: "reports#show"
    get "search", to: "searches#show"
    get "ask", to: "asks#show"

    resources :tasks, except: :new do
      member do
        post :complete
        post :reopen
        post :pause
        post :resume
        post :unschedule
      end
      collection do
        post :reorder
        post :autoplan
      end
    end
    resources :captures, only: %i[new create]
    resources :projects do
      member { post :archive; post :restore }
      collection { post :reorder }
    end
    resources :calendar_events, only: %i[create update destroy]
    resources :focus_sessions, only: %i[new create show update] do
      member { post :finish }
    end
    get "pages/daily", to: "pages#daily", as: :daily_page
    resources :pages do
      member { post :archive; post :restore; post :favorite; post :duplicate }
    end
    resources :routines do
      member { post :archive; post :restore }
      resources :runs, controller: "routine_runs", only: %i[new create show] do
        member { post :advance; post :defer; post :abandon }
      end
    end
    resources :notifications, only: %i[index update] do
      collection { post :read_all }
    end

    resource :settings, only: :show
    namespace :settings do
      resource :profile, only: %i[show update]
      resource :appearance, only: %i[show update]
      resource :workday, only: %i[show update]
      resource :notifications, only: %i[show update]
      resources :passkeys, only: %i[index create update destroy] do
        collection { post :options }
      end
      resources :devices, only: %i[index create destroy]
      resources :webhooks, only: %i[index create update destroy]
      resources :members, only: %i[index create destroy]
      resource :export, only: :show
      resource :import, only: %i[show create]
      resource :ask, only: %i[show update]
      resources :tags, only: %i[index update destroy]
      resources :connections, only: %i[index create update destroy], param: :provider do
        member { post :sync }
      end
    end
  end

  namespace :api do
    namespace :v1 do
      resource :server, only: :show
      resource :session, only: %i[create destroy] do
        post :code
        post "github/device", action: :github_device, as: :github_device
        post "github/token", action: :github_token, as: :github_token
        post "github/web", action: :github_web, as: :github_web
        post "github/web/token", action: :github_web_token, as: :github_web_token
      end
      resource :onboarding, only: %i[show update]
      resource :profile, only: :create
      resources :accounts, only: :create
      get "me", to: "me#show"
      patch "me", to: "me#update"
      get "changes", to: "changes#index"
      resources :tasks, only: %i[index show create update destroy] do
        member { post :complete; post :reopen; post :pause; post :resume; post :unschedule }
        collection { post :reorder; post :autoplan }
      end
      resources :projects, except: %i[new edit] do
        member { post :archive; post :restore }
        collection { post :reorder }
      end
      get "pages/daily", to: "pages#daily", as: :daily_page
      resources :pages, only: %i[index show create update] do
        member { post :archive; post :restore; post :favorite; post :duplicate }
      end
      resources :captures, only: :create
      resource :parse, only: :create
      resources :routines, only: %i[index show create update destroy] do
        member { post :archive; post :restore }
        resources :runs, controller: "routine_runs", only: %i[create show] do
          member { post :advance; post :defer; post :abandon }
        end
      end
      resource :today, only: :show
      resource :calendar, only: :show, controller: "calendar"
      resources :calendar_events, only: %i[create update destroy]
      resources :focus_sessions, only: %i[index show create update] do
        member { post :finish }
      end
      resources :notifications, only: %i[index update] do
        collection { post :read_all }
      end
      get "search", to: "searches#show"
      get "report", to: "reports#show"
      post "ask", to: "asks#create"
      namespace :settings do
        resources :passkeys, only: %i[index create update destroy] do
          collection { post :options }
        end
        resources :devices, only: %i[index create destroy]
        resources :webhooks, only: %i[index create update destroy]
        resources :members, only: %i[index destroy]
        resources :invitations, only: %i[create destroy]
        resource :export, only: :show
        resource :import, only: :create
        resource :ask, only: %i[show update]
        resources :tags, only: %i[index update destroy]
        resources :connections, only: %i[index create update destroy], param: :provider do
          member { post :sync }
        end
      end
    end
  end

  root "sessions#new"
end
