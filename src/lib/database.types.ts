export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export interface Database {
  public: {
    Tables: {
      profiles: {
        Row: {
          id: string;
          full_name: string;
          role: 'admin' | 'editor' | 'reviewer';
          avatar_initials: string;
          avatar_url?: string | null;
          is_active?: boolean | null;
          created_at: string;
        };
        Insert: {
          id: string;
          full_name: string;
          role?: 'admin' | 'editor' | 'reviewer';
          avatar_initials: string;
          avatar_url?: string | null;
          is_active?: boolean;
          created_at?: string;
        };
        Update: {
          id?: string;
          full_name?: string;
          role?: 'admin' | 'editor' | 'reviewer';
          avatar_initials?: string;
          avatar_url?: string | null;
          is_active?: boolean;
          created_at?: string;
        };
        Relationships: [];
      };
      items: {
        Row: {
          id: string;
          title: string;
          content_type: string;
          pillar: string;
          goal: string;
          post_date: string;
          post_time: string;
          due_date: string | null;
          original_due_date: string | null;
          size: 'small' | 'medium' | 'large' | null;
          submitted_for_review_at: string | null;
          approved_by: string | null;
          approved_at: string | null;
          has_been_approved_once: boolean;
          approval_count: number;
          current_approval_event_id: string | null;
          is_legacy_approved: boolean;
          status: string;
          priority: string;
          brief: string;
          copy_on_screen: string;
          copy_caption: string;
          copy_hashtags: string;
          copy_cta: string;
          copy_script: string;
          verify_date: boolean;
          assignee_id: string | null;
          created_by: string;
          created_at: string;
          updated_at: string;
          scheduled_at: string | null;
          scheduled_timezone: string;
          scheduling_method: 'meta_business_suite' | 'external_scheduler' | 'manual' | 'studio_api' | null;
          publisher_id: string | null;
          publishing_failure_reason: string | null;
          actual_published_at: string | null;
          confirmed_by: string | null;
          published_url: string | null;
          ig_media_id: string | null;
          metrics_sync_status: 'idle' | 'syncing' | 'synced' | 'error' | 'not_configured' | null;
          metrics_last_synced_at: string | null;
          metrics_sync_error: string | null;
          staged_media_url: string | null;
          staged_media_path: string | null;
          auto_publish_enabled: boolean;
          publish_idempotency_key: string | null;
        };
        Insert: {
          id?: string;
          title: string;
          content_type: string;
          pillar: string;
          goal: string;
          post_date: string;
          post_time: string;
          due_date?: string | null;
          original_due_date?: string | null;
          size?: 'small' | 'medium' | 'large' | null;
          status: string;
          priority: string;
          brief: string;
          copy_on_screen: string;
          copy_caption: string;
          copy_hashtags: string;
          copy_cta: string;
          copy_script: string;
          verify_date?: boolean;
          assignee_id?: string | null;
          created_by: string;
          created_at?: string;
          updated_at?: string;
          scheduled_at?: string | null;
          scheduled_timezone?: string;
          scheduling_method?: 'meta_business_suite' | 'external_scheduler' | 'manual' | 'studio_api' | null;
          publisher_id?: string | null;
          publishing_failure_reason?: string | null;
          actual_published_at?: string | null;
          confirmed_by?: string | null;
          published_url?: string | null;
          ig_media_id?: string | null;
          metrics_sync_status?: 'idle' | 'syncing' | 'synced' | 'error' | 'not_configured' | null;
          metrics_last_synced_at?: string | null;
          metrics_sync_error?: string | null;
          staged_media_url?: string | null;
          staged_media_path?: string | null;
          auto_publish_enabled?: boolean;
          publish_idempotency_key?: string | null;
        };
        Update: {
          id?: string;
          title?: string;
          content_type?: string;
          pillar?: string;
          goal?: string;
          post_date?: string;
          post_time?: string;
          due_date?: string | null;
          original_due_date?: string | null;
          size?: 'small' | 'medium' | 'large' | null;
          status?: string;
          priority?: string;
          brief?: string;
          copy_on_screen?: string;
          copy_caption?: string;
          copy_hashtags?: string;
          copy_cta?: string;
          copy_script?: string;
          verify_date?: boolean;
          assignee_id?: string | null;
          created_by?: string;
          created_at?: string;
          updated_at?: string;
          scheduled_at?: string | null;
          scheduled_timezone?: string;
          scheduling_method?: 'meta_business_suite' | 'external_scheduler' | 'manual' | 'studio_api' | null;
          publisher_id?: string | null;
          publishing_failure_reason?: string | null;
          actual_published_at?: string | null;
          confirmed_by?: string | null;
          published_url?: string | null;
          ig_media_id?: string | null;
          metrics_sync_status?: 'idle' | 'syncing' | 'synced' | 'error' | 'not_configured' | null;
          metrics_last_synced_at?: string | null;
          metrics_sync_error?: string | null;
          staged_media_url?: string | null;
          staged_media_path?: string | null;
          auto_publish_enabled?: boolean;
          publish_idempotency_key?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'items_assignee_id_fkey';
            columns: ['assignee_id'];
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'items_created_by_fkey';
            columns: ['created_by'];
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      content_types: {
        Row: {
          slug: string;
          label: string;
          default_checklist: unknown;
          requires_published_url: boolean;
          is_active: boolean;
          sort_order: number;
          created_at: string;
        };
        Insert: {
          slug: string;
          label: string;
          default_checklist?: unknown;
          requires_published_url?: boolean;
          is_active?: boolean;
          sort_order?: number;
          created_at?: string;
        };
        Update: {
          slug?: string;
          label?: string;
          default_checklist?: unknown;
          requires_published_url?: boolean;
          is_active?: boolean;
          sort_order?: number;
          created_at?: string;
        };
        Relationships: [];
      };
      item_schedule_history: {
        Row: {
          id: string;
          item_id: string;
          scheduled_at: string;
          scheduled_timezone: string;
          scheduling_method: 'meta_business_suite' | 'external_scheduler' | 'manual' | 'studio_api';
          publisher_id: string | null;
          reason: string | null;
          actor_id: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          item_id: string;
          scheduled_at: string;
          scheduled_timezone: string;
          scheduling_method: 'meta_business_suite' | 'external_scheduler' | 'manual' | 'studio_api';
          publisher_id?: string | null;
          reason?: string | null;
          actor_id?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          item_id?: string;
          scheduled_at?: string;
          scheduled_timezone?: string;
          scheduling_method?: 'meta_business_suite' | 'external_scheduler' | 'manual' | 'studio_api';
          publisher_id?: string | null;
          reason?: string | null;
          actor_id?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
      item_tasks: {
        Row: {
          id: string;
          item_id: string;
          role_label: string;
          assignee_id: string | null;
          status: 'pending' | 'in_progress' | 'done' | 'skipped';
          is_required: boolean;
          sort_order: number;
          updated_by: string | null;
          updated_at: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          item_id: string;
          role_label: string;
          assignee_id?: string | null;
          status?: 'pending' | 'in_progress' | 'done' | 'skipped';
          is_required?: boolean;
          sort_order?: number;
          updated_by?: string | null;
          updated_at?: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          item_id?: string;
          role_label?: string;
          assignee_id?: string | null;
          status?: 'pending' | 'in_progress' | 'done' | 'skipped';
          is_required?: boolean;
          sort_order?: number;
          updated_by?: string | null;
          updated_at?: string;
          created_at?: string;
        };
        Relationships: [];
      };
      item_url_history: {
        Row: {
          id: string;
          item_id: string;
          published_url: string;
          reason: string | null;
          actor_id: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          item_id: string;
          published_url: string;
          reason?: string | null;
          actor_id?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          item_id?: string;
          published_url?: string;
          reason?: string | null;
          actor_id?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
      case_studies: {
        Row: {
          id: string;
          source_item_id: string;
          challenge: string;
          execution: string;
          outcome_summary: string;
          status: 'draft' | 'published';
          created_by: string | null;
          updated_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          source_item_id: string;
          challenge?: string;
          execution?: string;
          outcome_summary?: string;
          status?: 'draft' | 'published';
          created_by?: string | null;
          updated_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          source_item_id?: string;
          challenge?: string;
          execution?: string;
          outcome_summary?: string;
          status?: 'draft' | 'published';
          created_by?: string | null;
          updated_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      item_metric_snapshots: {
        Row: {
          id: string;
          item_id: string;
          source: 'manual' | 'meta_graph_api';
          captured_at: string;
          captured_by: string | null;
          notes: string | null;
          views: number | null;
          reach: number | null;
          likes: number | null;
          comments_count: number | null;
          shares: number | null;
          saves: number | null;
          profile_visits: number | null;
          follows: number | null;
          link_clicks: number | null;
          avg_watch_time_sec: number | null;
        };
        Insert: {
          id?: string;
          item_id: string;
          source?: 'manual' | 'meta_graph_api';
          captured_at?: string;
          captured_by?: string | null;
          notes?: string | null;
          views?: number | null;
          reach?: number | null;
          likes?: number | null;
          comments_count?: number | null;
          shares?: number | null;
          saves?: number | null;
          profile_visits?: number | null;
          follows?: number | null;
          link_clicks?: number | null;
          avg_watch_time_sec?: number | null;
        };
        Update: {
          id?: string;
          item_id?: string;
          source?: 'manual' | 'meta_graph_api';
          captured_at?: string;
          captured_by?: string | null;
          notes?: string | null;
          views?: number | null;
          reach?: number | null;
          likes?: number | null;
          comments_count?: number | null;
          shares?: number | null;
          saves?: number | null;
          profile_visits?: number | null;
          follows?: number | null;
          link_clicks?: number | null;
          avg_watch_time_sec?: number | null;
        };
        Relationships: [];
      };
      item_references: {
        Row: {
          id: string;
          item_id: string;
          label: string;
          url: string;
          instruction: string;
          ref_type: string;
          sort_order: number;
          library_ref_id: string | null;
        };
        Insert: {
          id?: string;
          item_id: string;
          label: string;
          url: string;
          instruction: string;
          ref_type: string;
          sort_order: number;
          library_ref_id?: string | null;
        };
        Update: {
          id?: string;
          item_id?: string;
          label?: string;
          url?: string;
          instruction?: string;
          ref_type?: string;
          sort_order?: number;
          library_ref_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'item_references_item_id_fkey';
            columns: ['item_id'];
            referencedRelation: 'items';
            referencedColumns: ['id'];
          },
        ];
      };
      reference_library: {
        Row: {
          id: string;
          label: string;
          url: string;
          ref_type: string;
          instruction: string;
          pillar: string | null;
          created_by: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          label: string;
          url: string;
          ref_type?: string;
          instruction?: string;
          pillar?: string | null;
          created_by?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          label?: string;
          url?: string;
          ref_type?: string;
          instruction?: string;
          pillar?: string | null;
          created_by?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
      item_shots: {
        Row: {
          id: string;
          item_id: string;
          shot_order: string;
          visual: string;
          text_on_screen: string;
          sort_order: number;
        };
        Insert: {
          id?: string;
          item_id: string;
          shot_order: string;
          visual: string;
          text_on_screen: string;
          sort_order: number;
        };
        Update: {
          id?: string;
          item_id?: string;
          shot_order?: string;
          visual?: string;
          text_on_screen?: string;
          sort_order?: number;
        };
        Relationships: [
          {
            foreignKeyName: 'item_shots_item_id_fkey';
            columns: ['item_id'];
            referencedRelation: 'items';
            referencedColumns: ['id'];
          },
        ];
      };
      item_assets: {
        Row: {
          id: string;
          item_id: string;
          file_name: string;
          version_label: string;
          storage_path: string | null;
          mime_type: string | null;
          file_size: number | null;
          uploaded_by: string | null;
          uploaded_at: string;
          asset_type: 'upload' | 'external_link';
          external_url: string | null;
          provider: string | null;
        };
        Insert: {
          id?: string;
          item_id: string;
          file_name: string;
          version_label: string;
          storage_path?: string | null;
          mime_type?: string | null;
          file_size?: number | null;
          uploaded_by?: string | null;
          uploaded_at?: string;
          asset_type?: 'upload' | 'external_link';
          external_url?: string | null;
          provider?: string | null;
        };
        Update: {
          id?: string;
          item_id?: string;
          file_name?: string;
          version_label?: string;
          storage_path?: string | null;
          mime_type?: string | null;
          file_size?: number | null;
          uploaded_by?: string | null;
          uploaded_at?: string;
          asset_type?: 'upload' | 'external_link';
          external_url?: string | null;
          provider?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'item_assets_item_id_fkey';
            columns: ['item_id'];
            referencedRelation: 'items';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'item_assets_uploaded_by_fkey';
            columns: ['uploaded_by'];
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      item_checklist: {
        Row: {
          id: string;
          item_id: string;
          label: string;
          done: boolean;
          sort_order: number;
        };
        Insert: {
          id?: string;
          item_id: string;
          label: string;
          done?: boolean;
          sort_order: number;
        };
        Update: {
          id?: string;
          item_id?: string;
          label?: string;
          done?: boolean;
          sort_order?: number;
        };
        Relationships: [
          {
            foreignKeyName: 'item_checklist_item_id_fkey';
            columns: ['item_id'];
            referencedRelation: 'items';
            referencedColumns: ['id'];
          },
        ];
      };
      item_comments: {
        Row: {
          id: string;
          item_id: string | null;
          lead_id: string | null;
          author_id: string;
          author_name: string | null;
          body: string;
          created_at: string;
          updated_at: string;
          deleted_at: string | null;
          deleted_by: string | null;
        };
        Insert: {
          id?: string;
          item_id?: string | null;
          lead_id?: string | null;
          author_id: string;
          author_name?: string | null;
          body: string;
          created_at?: string;
          updated_at?: string;
          deleted_at?: string | null;
          deleted_by?: string | null;
        };
        Update: {
          id?: string;
          item_id?: string | null;
          lead_id?: string | null;
          author_id?: string;
          author_name?: string | null;
          body?: string;
          created_at?: string;
          updated_at?: string;
          deleted_at?: string | null;
          deleted_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'item_comments_item_id_fkey';
            columns: ['item_id'];
            referencedRelation: 'items';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'item_comments_author_id_fkey';
            columns: ['author_id'];
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      comment_mentions: {
        Row: {
          id: string;
          comment_id: string;
          mentioned_id: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          comment_id: string;
          mentioned_id: string;
          created_at?: string;
        };
        Update: never;
        Relationships: [];
      };
      activity_events: {
        Row: {
          id: string;
          event_type: string;
          entity_type: 'item' | 'lead' | 'comment' | 'asset' | 'system';
          entity_id: string;
          actor_id: string | null;
          actor_name: string;
          summary: string;
          metadata: Json;
          dedup_key: string | null;
          created_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      change_events: {
        Row: {
          id: string;
          entity_type: 'item' | 'lead';
          entity_id: string;
          change_type: string;
          field_name: string;
          old_value: string | null;
          new_value: string | null;
          actor_id: string | null;
          actor_name: string;
          affected_user_ids: string[];
          summary: string;
          metadata: Json;
          dedup_key: string | null;
          created_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      change_acknowledgements: {
        Row: {
          id: string;
          change_event_id: string;
          user_id: string;
          acknowledged_at: string;
        };
        Insert: {
          id?: string;
          change_event_id: string;
          user_id: string;
          acknowledged_at?: string;
        };
        Update: never;
        Relationships: [];
      };
      leads: {
        Row: {
          id: string;
          lead_date: string;
          source: string;
          name: string;
          contact: string;
          service: string;
          budget: string;
          status: string;
          follow_up: string | null;
          owner_id: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          lead_date: string;
          source: string;
          name: string;
          contact: string;
          service: string;
          budget: string;
          status: string;
          follow_up?: string | null;
          owner_id: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          lead_date?: string;
          source?: string;
          name?: string;
          contact?: string;
          service?: string;
          budget?: string;
          status?: string;
          follow_up?: string | null;
          owner_id?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'leads_owner_id_fkey';
            columns: ['owner_id'];
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      score_ledger: {
        Row: {
          id: string;
          event_id: string;
          member_id: string;
          item_id: string | null;
          delay_event_id: string | null;
          policy_id: string | null;
          entry_type: 'penalty' | 'reversal' | 'adjustment' | 'reward';
          point_delta: number;
          reason: string;
          actor_id: string | null;
          source_event_type: string;
          source_event_id: string | null;
          reversal_of_id: string | null;
          metadata: Json;
          created_at: string;
        };
        Insert: {
          id?: string;
          event_id: string;
          member_id: string;
          item_id?: string | null;
          delay_event_id?: string | null;
          policy_id?: string | null;
          entry_type: 'penalty' | 'reversal' | 'adjustment' | 'reward';
          point_delta: number;
          reason: string;
          actor_id?: string | null;
          source_event_type: string;
          source_event_id?: string | null;
          reversal_of_id?: string | null;
          metadata?: Json;
          created_at?: string;
        };
        Update: never;
        Relationships: [];
      };
      item_delay_events: {
        Row: {
          id: string;
          item_id: string;
          member_id: string | null;
          original_due_date: string;
          effective_due_date: string;
          event_type: 'overdue_initial' | 'overdue_revised';
          detected_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      item_delay_revisions: {
        Row: {
          id: string;
          item_id: string;
          delay_event_id: string | null;
          submitted_by: string;
          previous_due_date: string;
          revised_due_date: string;
          original_due_date: string;
          reason: string;
          created_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      item_delay_excuses: {
        Row: {
          id: string;
          delay_event_id: string;
          excused_by: string;
          reason: string;
          reversal_ledger_id: string | null;
          created_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      notifications: {
        Row: {
          id: string;
          user_id: string;
          change_event_id: string | null;
          comment_id: string | null;
          title: string;
          message: string;
          event_type: string;
          entity_type: string;
          entity_id: string;
          action_url: string | null;
          read: boolean;
          read_at: string | null;
          created_at: string;
        };
        Insert: never;
        Update: {
          read?: boolean;
          read_at?: string | null;
        };
        Relationships: [];
      };
      item_approval_events: {
        Row: {
          id: string;
          item_id: string;
          approver_id: string;
          approver_name_snapshot: string;
          assignee_id_snapshot: string;
          created_by_snapshot: string;
          size_snapshot: 'small' | 'medium' | 'large';
          due_date_snapshot: string | null;
          submitted_for_review_at_snapshot: string;
          approved_at: string;
          approval_seq: number;
          is_first_approval: boolean;
          is_on_time: boolean;
          reward_issued: boolean;
          reward_skip_reason: 'rules_inactive' | 'already_rewarded' | null;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      reward_rules: {
        Row: {
          id: string;
          rule_key: 'base_small' | 'base_medium' | 'base_large' | 'ontime_bonus';
          title: string;
          point_delta: number;
          description: string;
          is_active: boolean;
          created_by: string | null;
          updated_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: never;
        Update: {
          is_active?: boolean;
        };
        Relationships: [];
      };
      badge_definitions: {
        Row: {
          id: string;
          badge_key: 'first_on_time' | 'streak_5';
          title: string;
          description: string;
          is_repeatable: boolean;
          is_active: boolean;
          created_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      member_badges: {
        Row: {
          id: string;
          member_id: string;
          badge_id: string;
          period_key: string;
          item_id: string | null;
          metadata: Json;
          awarded_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      member_badge_revocations: {
        Row: {
          id: string;
          member_badge_id: string;
          revoked_by: string;
          reason: string;
          revoked_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      member_weekly_streaks: {
        Row: {
          member_id: string;
          week_start_ist: string;
          outcome: 'qualify' | 'pause' | 'break' | 'pending';
          streak_count: number;
          is_finalized: boolean;
          evaluation_version: number;
          evaluated_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      instagram_lead_suggestions: {
        Row: {
          id: string;
          source_item_id: string | null;
          ig_comment_id: string;
          ig_username: string;
          comment_text: string;
          post_url: string | null;
          matched_keyword: string;
          status: 'pending' | 'added' | 'dismissed';
          converted_lead_id: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          source_item_id?: string | null;
          ig_comment_id: string;
          ig_username: string;
          comment_text: string;
          post_url?: string | null;
          matched_keyword: string;
          status?: 'pending' | 'added' | 'dismissed';
          converted_lead_id?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          source_item_id?: string | null;
          ig_comment_id?: string;
          ig_username?: string;
          comment_text?: string;
          post_url?: string | null;
          matched_keyword?: string;
          status?: 'pending' | 'added' | 'dismissed';
          converted_lead_id?: string | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'instagram_lead_suggestions_source_item_id_fkey';
            columns: ['source_item_id'];
            referencedRelation: 'items';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'instagram_lead_suggestions_converted_lead_id_fkey';
            columns: ['converted_lead_id'];
            referencedRelation: 'leads';
            referencedColumns: ['id'];
          },
        ];
      };
    };
    Views: {
      item_accountability_summary: {
        Row: {
          item_id: string;
          title: string;
          status: string;
          assignee_id: string | null;
          due_date: string | null;
          original_due_date: string | null;
          completed_at: string | null;
          cancelled_at: string | null;
          is_completed: boolean;
          is_cancelled: boolean;
          is_overdue: boolean;
          delay_event_count: number;
          revision_count: number;
          is_excused: boolean;
          needs_delay_explanation: boolean;
          latest_detected_at: string | null;
          latest_delay_reason: string | null;
          latest_revised_due_date: string | null;
        };
        Relationships: [];
      };
      active_member_badges: {
        Row: {
          id: string;
          member_id: string;
          badge_id: string;
          period_key: string;
          item_id: string | null;
          metadata: Json;
          awarded_at: string;
        };
        Relationships: [];
      };
      member_score_totals: {
        Row: {
          member_id: string;
          full_name: string;
          role: 'admin' | 'editor' | 'reviewer';
          is_active: boolean;
          total_score: number;
          ledger_entry_count: number;
          last_scored_at: string | null;
        };
        Relationships: [];
      };
    };
    Functions: {
      finalize_completed_weeks: {
        Args: { p_member_id?: string | null };
        Returns: number;
      };
      revoke_member_badge: {
        Args: { p_member_badge_id: string; p_reason: string };
        Returns: string;
      };
      approve_item: {
        Args: { p_item_id: string };
        Returns: Array<{
          approval_event_id: string;
          item_id: string;
          reward_issued: boolean;
          base_points: number;
          ontime_points: number;
        }>;
      };
      record_overdue_events: {
        Args: { p_as_of_date?: string | null };
        Returns: Array<{
          delay_event_id: string;
          item_id: string;
          member_id: string | null;
          points_applied: number | null;
          ledger_entry_id: string | null;
        }>;
      };
      submit_item_delay_revision: {
        Args: {
          p_item_id: string;
          p_reason: string;
          p_revised_due_date: string;
        };
        Returns: string;
      };
      excuse_item_delay: {
        Args: {
          p_delay_event_id: string;
          p_reason: string;
        };
        Returns: string;
      };
      admin_reverse_score_entry: {
        Args: {
          p_ledger_id: string;
          p_reason: string;
        };
        Returns: string;
      };
      admin_adjust_score: {
        Args: {
          p_member_id: string;
          p_point_delta: number;
          p_reason: string;
          p_item_id?: string | null;
          p_idempotency_key?: string | null;
        };
        Returns: string;
      };
      create_item_comment_with_mentions: {
        Args: {
          p_item_id: string;
          p_body: string;
          p_mentioned_ids?: string[];
        };
        Returns: Array<{
          id: string;
          item_id: string | null;
          lead_id: string | null;
          author_id: string;
          author_name: string | null;
          body: string;
          created_at: string;
          updated_at: string;
          deleted_at: string | null;
          deleted_by: string | null;
        }>;
      };
      update_item_comment_with_mentions: {
        Args: {
          p_comment_id: string;
          p_body: string;
          p_mentioned_ids?: string[];
        };
        Returns: Array<{
          id: string;
          item_id: string | null;
          lead_id: string | null;
          author_id: string;
          author_name: string | null;
          body: string;
          created_at: string;
          updated_at: string;
          deleted_at: string | null;
          deleted_by: string | null;
        }>;
      };
      soft_delete_item_comment: {
        Args: {
          p_comment_id: string;
        };
        Returns: Array<{
          id: string;
          item_id: string | null;
          lead_id: string | null;
          author_id: string;
          author_name: string | null;
          body: string;
          created_at: string;
          updated_at: string;
          deleted_at: string | null;
          deleted_by: string | null;
        }>;
      };
    };
    Enums: {
      [_ in never]: never;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
}
