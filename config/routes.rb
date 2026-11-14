Rails.application.routes.draw do
  get "up" => "rails/health#show", as: :rails_health_check

  # A verified custom domain answers only with its published pages.
  constraints(PublishingDomain) do
    get "/", to: "published_pages#index", as: nil
    get ":slug", to: "published_pages#show", as: nil
    post ":slug", to: "published_pages#unlock", as: nil
    match "*path", to: "published_pages#missing", via: :all, as: nil
  end
  # Asked by the TLS proxy before it gets a certificate for a host.
  get "domains/tls_allowed", to: "publishing_domains#tls_allowed"

  # Before the ":account_id" scope, which would take "mcp", "p" or "docs" as a workspace.
  get "p/:slug", to: "published_pages#show", as: :published_page
  post "p/:slug", to: "published_pages#unlock"
  post "mcp", to: "mcp#create"
  match "mcp", to: "mcp#unsupported", via: %i[get delete]
  get "docs", to: "docs#index", as: :docs
  get "docs/:page", to: "docs#show", as: :doc, constraints: { page: /api|mcp|publishing|self-hosting|extensions|extension-components|extension-api|sharing-extensions/ }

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

  # Provider callbacks and inbound webhooks carry no account in the URL.
  namespace :integrations do
    get "mcp/start", to: "mcp#start", as: :mcp_start
    get "mcp/callback", to: "mcp#callback", as: :mcp_callback
    get ":provider/callback", to: "callbacks#show", as: :callback
    get ":provider/start", to: "starts#show", as: :start
    post "slack/events", to: "slack_events#create"
    post "slack/commands", to: "slack_events#command"
    post "google_calendar/notifications", to: "google_notifications#create"
    post "todoist/webhooks", to: "todoist_webhooks#create"
  end

  # The web app is the client build served with a browser session.
  scope ":account_id", as: :account do
    get "/", to: "starts#show", as: :root
    get "start", to: "starts#show", as: :start
    get "app", to: "app#show", as: :app
    # Reloads and deep links; the client reads the route from the address.
    get "app/*path", to: "app#show", as: :app_route, format: false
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
      resources :accounts, only: %i[create destroy]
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
        resource :publication, only: %i[show update destroy] do
          get :check
          # An end-to-end encrypted page's body is too long for a query string.
          post :check
        end
      end
      resources :publishing_domains, only: %i[index show create destroy] do
        member { post :check }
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
      resources :calendar_events, only: %i[index show create update destroy]
      resources :focus_sessions, only: %i[index show create update] do
        member { post :finish }
      end
      resources :notifications, only: %i[index update] do
        collection { post :read_all }
      end
      resources :collection_keys, only: %i[index create] do
        collection { put :device; post :countersign }
      end
      resource :identity_key, only: %i[show create destroy] do
        put :rotate
        post :grants
        post :signatures
      end
      get "search", to: "searches#show"
      get "report", to: "reports#show"
      post "ask", to: "asks#create"
      constraints extension_id: /[a-z0-9][a-z0-9-]{1,63}/ do
        get "extensions", to: "extensions#index"
        put "extensions/:extension_id", to: "extensions#update"
        delete "extensions/:extension_id", to: "extensions#destroy"
        put "extensions/:extension_id/encryption/:collection", to: "extension_encryptions#update"
        get "extensions/aquamarine/encryption/:collection/records", to: "extension_encryptions#core_records"
        scope "extensions/:extension_id/records/:collection", controller: :extension_records do
          get "/", action: :index
          post "/", action: :create
          get ":id", action: :show
          patch ":id", action: :update
          delete ":id", action: :destroy
        end
        scope "extensions/:extension_id/files", controller: :extension_files do
          post "/", action: :create
          get ":id", action: :show
          delete ":id", action: :destroy
        end
      end
      namespace :ai do
        resource :settings, only: %i[show update]
        resources :providers, only: %i[index create update destroy] do
          member { post :test }
        end
        resource :web_search, only: %i[update destroy] do
          post :test
        end
        resources :servers, only: %i[index create update destroy] do
          member do
            post :refresh
            post :sign_in
          end
        end
        resources :runs, only: %i[index show create destroy] do
          member { get :conversation }
        end
        resources :actions, only: :index do
          member do
            post :apply
            post :reject
            post :undo
          end
        end
      end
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

  root "home#show"
end
