CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE app_user
(
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email      VARCHAR(255) UNIQUE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE auth_identity
(
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    app_user_id    UUID         NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
    issuer         VARCHAR(255) NOT NULL,
    subject        VARCHAR(255) NOT NULL,
    email_snapshot VARCHAR(255),
    email_verified BOOLEAN,
    created_at     TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_seen_at   TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_auth_identity_issuer_subject UNIQUE (issuer, subject),
    CONSTRAINT ck_auth_identity_issuer_subject_not_blank
        CHECK (btrim(issuer) <> '' AND btrim(subject) <> '')
);

CREATE INDEX idx_auth_identity_app_user ON auth_identity (app_user_id);
CREATE INDEX idx_auth_identity_issuer_subject ON auth_identity (issuer, subject);

CREATE TABLE auth_session
(
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    token_hash          VARCHAR(64)  NOT NULL UNIQUE,
    app_user_id         UUID         NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
    dev_principal       BOOLEAN      NOT NULL DEFAULT FALSE,
    created_at          TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_seen_at        TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    idle_expires_at     TIMESTAMP WITH TIME ZONE NOT NULL,
    absolute_expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    revoked_at          TIMESTAMP WITH TIME ZONE,
    CONSTRAINT ck_auth_session_token_hash CHECK (token_hash ~ '^[0-9a-fA-F]{64}$'),
    CONSTRAINT ck_auth_session_idle_expiry CHECK (idle_expires_at >= created_at),
    CONSTRAINT ck_auth_session_absolute_expiry CHECK (absolute_expires_at >= idle_expires_at),
    CONSTRAINT ck_auth_session_revoked_at CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);

CREATE INDEX idx_auth_session_app_user ON auth_session (app_user_id);
CREATE INDEX idx_auth_session_expiry ON auth_session (absolute_expires_at);
CREATE INDEX idx_auth_session_token_hash ON auth_session (token_hash);

CREATE TABLE chess_account
(
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    platform   VARCHAR(20)  NOT NULL,
    username   VARCHAR(255) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT ck_chess_account_platform CHECK (platform = btrim(platform) AND platform IN ('CHESS_COM')),
    CONSTRAINT ck_chess_account_username CHECK (username = btrim(username) AND btrim(username) <> '')
);

CREATE UNIQUE INDEX uk_chess_account_platform_username_ci
    ON chess_account (lower(platform), lower(username));
CREATE INDEX idx_chess_account_platform_username ON chess_account (platform, username);

CREATE TABLE account_connection
(
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    app_user_id      UUID NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
    chess_account_id UUID NOT NULL REFERENCES chess_account (id) ON DELETE CASCADE,
    connected_at     TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_account_connection_user_account UNIQUE (app_user_id, chess_account_id),
    CONSTRAINT uk_account_connection_user UNIQUE (app_user_id)
);

CREATE INDEX idx_account_connection_account ON account_connection (chess_account_id);

CREATE TABLE async_job
(
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- #457: NO ACTION, not CASCADE/SET NULL. There is no AppUser deletion path today, and no
    -- policy authorizes destroying job audit records or silently re-attributing them to a guest.
    app_user_id          UUID REFERENCES app_user (id) ON DELETE NO ACTION,
    chess_account_id     UUID REFERENCES chess_account (id) ON DELETE SET NULL,
    username             VARCHAR(255) NOT NULL,
    platform             VARCHAR(20)  NOT NULL,
    status               VARCHAR(20)  NOT NULL DEFAULT 'QUEUED',
    games_imported       INT         NOT NULL DEFAULT 0,
    games_skipped        INT         NOT NULL DEFAULT 0,
    games_processed      INT         NOT NULL DEFAULT 0,
    games_found          INT         NOT NULL DEFAULT 0,
    analysis_status      VARCHAR(20) NOT NULL DEFAULT 'NOT_STARTED',
    failure_reason       VARCHAR(30),
    failed_position_ids  TEXT,
    from_date            VARCHAR(7),
    to_date              VARCHAR(7),
    time_controls_csv    VARCHAR(64),
    player_color         VARCHAR(10),
    analysis_multi_pv    INT,
    max_eligible_games      INT,
    eligible_games_selected INT         NOT NULL DEFAULT 0,
    configuration_state  VARCHAR(20) NOT NULL DEFAULT 'UNRESOLVED',
    worker_token         UUID,
    lease_expires_at     TIMESTAMP WITH TIME ZONE,
    started_at           TIMESTAMP WITH TIME ZONE,
    created_at           TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at           TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT ck_async_job_status
        CHECK (status IN ('QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED')),
    CONSTRAINT ck_async_job_failure_reason
        CHECK (failure_reason IS NULL OR failure_reason IN
            ('CHESS_COM_UNREACHABLE', 'CHESS_COM_BUSY', 'PLAYER_NOT_FOUND', 'INTERRUPTED', 'INTERNAL')),
    CONSTRAINT ck_async_job_platform
        CHECK (platform IN ('CHESS_COM')),
    CONSTRAINT ck_async_job_username
        CHECK (username = btrim(username) AND btrim(username) <> ''),
    CONSTRAINT ck_async_job_player_color
        CHECK (player_color IS NULL OR player_color IN ('WHITE', 'BLACK', 'BOTH')),
    CONSTRAINT ck_async_job_analysis_multi_pv
        CHECK (analysis_multi_pv IS NULL OR analysis_multi_pv > 0),
    CONSTRAINT ck_async_job_max_eligible_games
        CHECK (max_eligible_games IS NULL OR max_eligible_games > 0),
    CONSTRAINT ck_async_job_from_date
        CHECK (from_date IS NULL OR from_date ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    CONSTRAINT ck_async_job_to_date
        CHECK (to_date IS NULL OR to_date ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    CONSTRAINT ck_async_job_date_range
        CHECK (from_date IS NULL OR to_date IS NULL OR from_date <= to_date),
    CONSTRAINT ck_async_job_time_controls
        CHECK (
            time_controls_csv IS NULL OR
            time_controls_csv IN (
                'BLITZ',
                'BULLET',
                'CLASSICAL',
                'RAPID',
                'BLITZ,BULLET',
                'BLITZ,CLASSICAL',
                'BLITZ,RAPID',
                'BULLET,CLASSICAL',
                'BULLET,RAPID',
                'CLASSICAL,RAPID',
                'BLITZ,BULLET,CLASSICAL',
                'BLITZ,BULLET,RAPID',
                'BLITZ,CLASSICAL,RAPID',
                'BULLET,CLASSICAL,RAPID',
                'BLITZ,BULLET,CLASSICAL,RAPID'
            )
        ),
    CONSTRAINT ck_async_job_configuration_state
        CHECK (configuration_state IN ('READY', 'UNRESOLVED')),
    CONSTRAINT ck_async_job_ready_configuration
        CHECK (
            configuration_state <> 'READY' OR
            (
                chess_account_id IS NOT NULL
                AND
                btrim(username) <> ''
                AND platform = 'CHESS_COM'
                AND player_color IS NOT NULL
                AND time_controls_csv IS NOT NULL
                AND btrim(time_controls_csv) <> ''
            )
        )
);

CREATE INDEX idx_async_job_chess_account_id ON async_job (chess_account_id);
CREATE INDEX idx_async_job_username_status ON async_job (lower(platform), lower(username), status);
CREATE INDEX idx_async_job_updated_at ON async_job (updated_at);
CREATE INDEX idx_async_job_processing_lease ON async_job (status, lease_expires_at);
CREATE UNIQUE INDEX uk_async_job_active_account
    ON async_job (chess_account_id)
    WHERE status IN ('QUEUED', 'PROCESSING');

CREATE FUNCTION mark_async_jobs_unresolved_before_account_delete()
RETURNS TRIGGER AS
$$
BEGIN
    UPDATE async_job
    SET configuration_state = 'UNRESOLVED',
        updated_at = CURRENT_TIMESTAMP
    WHERE chess_account_id = OLD.id
      AND configuration_state = 'READY';
    RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_chess_account_async_jobs_unresolved
    BEFORE DELETE ON chess_account
    FOR EACH ROW
    EXECUTE FUNCTION mark_async_jobs_unresolved_before_account_delete();

CREATE TABLE game
(
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    chess_account_id UUID         NOT NULL REFERENCES chess_account (id) ON DELETE CASCADE,
    platform_game_id VARCHAR(255) NOT NULL,
    pgn              TEXT         NOT NULL,
    time_control     VARCHAR(50),
    played_at        TIMESTAMP WITH TIME ZONE,
    result           VARCHAR(50),
    white_outcome    VARCHAR(4) CONSTRAINT ck_game_white_outcome CHECK (white_outcome IN ('WIN', 'DRAW', 'LOSS')),
    white_username   VARCHAR(255),
    black_username   VARCHAR(255),
    analysis_requested_at TIMESTAMP WITH TIME ZONE,
    created_at       TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_game_account_platform_game UNIQUE (chess_account_id, platform_game_id)
);

CREATE INDEX idx_game_chess_account_id ON game (chess_account_id);
CREATE INDEX idx_game_account_played_at ON game (chess_account_id, played_at DESC);

-- #897/#889: the account's last account-wide analysis and the one guest token that can read its analyses.
-- Live state (running or waiting) is held in memory only.
CREATE TABLE account_analysis
(
    chess_account_id    UUID PRIMARY KEY REFERENCES chess_account (id) ON DELETE CASCADE,
    run_state           VARCHAR(20),
    queued_position_ids TEXT,
    run_by_guest        BOOLEAN NOT NULL DEFAULT FALSE,
    guest_token_hash    VARCHAR(64),
    CONSTRAINT ck_account_analysis_run_state
        CHECK (run_state IN ('RUNNING', 'STOPPED', 'PARTLY_ANALYSED', 'COMPLETED'))
);

CREATE TABLE position
(
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    hash       VARCHAR(255) NOT NULL UNIQUE,
    fen        TEXT         NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_position_hash ON position (hash);

CREATE TABLE position_occurrence
(
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    game_id          UUID        NOT NULL REFERENCES game (id) ON DELETE CASCADE,
    position_id      UUID        NOT NULL REFERENCES position (id) ON DELETE CASCADE,
    chess_account_id UUID        NOT NULL REFERENCES chess_account (id) ON DELETE CASCADE,
    ply_number       INT         NOT NULL,
    move_played      VARCHAR(20) NOT NULL,
    player_color     VARCHAR(10) NOT NULL,
    decision_time_ms BIGINT,
    remaining_clock_ms BIGINT,
    created_at       TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT ck_position_occurrence_ply CHECK (ply_number >= 0),
    CONSTRAINT ck_position_occurrence_decision_time CHECK (decision_time_ms IS NULL OR decision_time_ms >= 0),
    CONSTRAINT ck_position_occurrence_remaining_clock CHECK (remaining_clock_ms IS NULL OR remaining_clock_ms >= 0),
    CONSTRAINT uk_position_occurrence_identity UNIQUE (game_id, position_id, ply_number, player_color),
    CONSTRAINT ck_position_occurrence_player_color CHECK (player_color IN ('WHITE', 'BLACK'))
);

CREATE INDEX idx_position_occurrence_game_id ON position_occurrence (game_id);
CREATE INDEX idx_position_occurrence_position_id ON position_occurrence (position_id);
CREATE INDEX idx_position_occurrence_chess_account_id ON position_occurrence (chess_account_id);
CREATE INDEX idx_position_occurrence_account_color_position
    ON position_occurrence (chess_account_id, player_color, position_id);

CREATE TABLE engine_analysis
(
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    position_id      UUID        NOT NULL REFERENCES position (id) ON DELETE CASCADE,
    depth            INT         NOT NULL,
    baseline_eval_cp INT,
    baseline_eval_mate INT,
    best_move        VARCHAR(10),
    best_move_eval_cp INT,
    best_move_eval_mate INT,
    analyzed_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    multi_pv         INT,
    CONSTRAINT ck_engine_analysis_depth CHECK (depth > 0),
    CONSTRAINT ck_engine_analysis_baseline_eval_mate CHECK (baseline_eval_mate IS NULL OR baseline_eval_mate <> 0),
    CONSTRAINT ck_engine_analysis_best_move_eval_mate CHECK (best_move_eval_mate IS NULL OR best_move_eval_mate <> 0),
    CONSTRAINT ck_engine_analysis_baseline_eval_excl CHECK (baseline_eval_cp IS NULL OR baseline_eval_mate IS NULL),
    CONSTRAINT ck_engine_analysis_best_move_eval_excl CHECK (best_move_eval_cp IS NULL OR best_move_eval_mate IS NULL),
    CONSTRAINT uk_engine_analysis_position UNIQUE (position_id)
);

CREATE INDEX idx_engine_analysis_position_id ON engine_analysis (position_id);

CREATE TABLE engine_move_evaluation
(
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    engine_analysis_id UUID             NOT NULL REFERENCES engine_analysis (id) ON DELETE CASCADE,
    move               VARCHAR(10)      NOT NULL,
    eval_cp            INT,
    eval_mate          INT,
    eval_loss_from_best DOUBLE PRECISION,
    CONSTRAINT ck_engine_move_evaluation_eval_mate CHECK (eval_mate IS NULL OR eval_mate <> 0),
    CONSTRAINT ck_engine_move_evaluation_eval_excl CHECK (eval_cp IS NULL OR eval_mate IS NULL),
    CONSTRAINT uk_engine_move_evaluation_analysis_move UNIQUE (engine_analysis_id, move)
);

CREATE INDEX idx_engine_move_evaluation_analysis_id ON engine_move_evaluation (engine_analysis_id);

CREATE TABLE user_position_weakness
(
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    chess_account_id UUID             NOT NULL REFERENCES chess_account (id) ON DELETE CASCADE,
    position_id      UUID             NOT NULL REFERENCES position (id) ON DELETE CASCADE,
    player_color     VARCHAR(10)      NOT NULL,
    mistake_count    INT              NOT NULL DEFAULT 0,
    mistake_rate     DOUBLE PRECISION,
    average_loss     DOUBLE PRECISION,
    priority         DOUBLE PRECISION,
    moves_played     TEXT,
    game_urls        TEXT,
    updated_at       TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_user_position_weakness_scope UNIQUE (chess_account_id, position_id, player_color),
    CONSTRAINT ck_user_position_weakness_color CHECK (player_color IN ('WHITE', 'BLACK', 'BOTH'))
);

CREATE INDEX idx_user_position_weakness_chess_account_id ON user_position_weakness (chess_account_id);
CREATE INDEX idx_user_position_weakness_query
    ON user_position_weakness (chess_account_id, player_color, mistake_count, priority DESC);
CREATE INDEX idx_user_position_weakness_position_id ON user_position_weakness (position_id);

CREATE TABLE user_position_stats
(
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    chess_account_id UUID        NOT NULL REFERENCES chess_account (id) ON DELETE CASCADE,
    position_id      UUID        NOT NULL REFERENCES position (id) ON DELETE CASCADE,
    player_color     VARCHAR(10) NOT NULL,
    times_reached    INT         NOT NULL DEFAULT 0,
    updated_at       TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_user_position_stats_scope UNIQUE (chess_account_id, position_id, player_color),
    CONSTRAINT ck_user_position_stats_color CHECK (player_color IN ('WHITE', 'BLACK', 'BOTH'))
);

CREATE INDEX idx_user_position_stats_chess_account_id ON user_position_stats (chess_account_id);
CREATE INDEX idx_user_position_stats_account_color_times_reached
    ON user_position_stats (chess_account_id, player_color, times_reached DESC);

CREATE TABLE imported_archive
(
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    chess_account_id UUID         NOT NULL REFERENCES chess_account (id) ON DELETE CASCADE,
    archive_url      VARCHAR(512) NOT NULL,
    year_month       VARCHAR(7)   NOT NULL,
    filter_counts    JSONB        NOT NULL DEFAULT '{}',
    imported_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_imported_archive_account_url UNIQUE (chess_account_id, archive_url),
    CONSTRAINT ck_imported_archive_year_month CHECK (year_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);

CREATE INDEX idx_imported_archive_chess_account_id ON imported_archive (chess_account_id);

ALTER TABLE game
    ADD COLUMN imported_archive_id UUID REFERENCES imported_archive (id) ON DELETE SET NULL;

CREATE INDEX idx_game_imported_archive_id ON game (imported_archive_id);

CREATE TABLE archive_derived_processing
(
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    imported_archive_id UUID NOT NULL REFERENCES imported_archive (id) ON DELETE CASCADE,
    status              VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    attempt_count       INT NOT NULL DEFAULT 0,
    last_error          TEXT,
    worker_token        UUID,
    started_at          TIMESTAMP WITH TIME ZONE,
    lease_expires_at    TIMESTAMP WITH TIME ZONE,
    completed_at        TIMESTAMP WITH TIME ZONE,
    updated_at          TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_archive_derived_processing_archive UNIQUE (imported_archive_id),
    CONSTRAINT ck_archive_derived_processing_status CHECK (status IN ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED')),
    CONSTRAINT ck_archive_derived_processing_attempts CHECK (attempt_count >= 0)
);

CREATE INDEX idx_archive_derived_processing_status ON archive_derived_processing (status, updated_at);
CREATE INDEX idx_archive_derived_processing_archive ON archive_derived_processing (imported_archive_id);

CREATE UNIQUE INDEX uk_app_user_email_canonical
    ON app_user (lower(email))
    WHERE email IS NOT NULL;

CREATE TABLE local_credential
(
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    app_user_id   UUID         NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
    password_hash VARCHAR(255) NOT NULL,
    created_at    TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at    TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_local_credential_app_user UNIQUE (app_user_id)
);

CREATE INDEX idx_local_credential_app_user ON local_credential (app_user_id);

CREATE TABLE puzzle_scheduling_event
(
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- #457: NO ACTION, not CASCADE/SET NULL. SET NULL would reclassify a personal claim as a
    -- guest claim and collide under the NULLS NOT DISTINCT index below; CASCADE would destroy
    -- personal training history. Revisit only under an explicit account-erasure policy.
    app_user_id           UUID REFERENCES app_user (id) ON DELETE NO ACTION,
    chess_account_id      UUID         NOT NULL REFERENCES chess_account (id) ON DELETE CASCADE,
    position_id           UUID         NOT NULL REFERENCES position (id) ON DELETE CASCADE,
    player_color          VARCHAR(10)  NOT NULL,
    event_type            VARCHAR(32)  NOT NULL,
    position_occurrence_id UUID REFERENCES position_occurrence (id) ON DELETE CASCADE,
    occurred_at           TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    submission_id         UUID,
    submitted_move        VARCHAR(255),
    CONSTRAINT ck_puzzle_submission CHECK (
        (submission_id IS NULL AND submitted_move IS NULL) OR
        (submission_id IS NOT NULL AND submitted_move IS NOT NULL
         AND length(trim(submitted_move)) > 0 AND submitted_move = trim(submitted_move)
         AND app_user_id IS NOT NULL AND position_occurrence_id IS NULL
         AND event_type IN ('SOLVED', 'FAILED'))
    ),
    CONSTRAINT ck_puzzle_event_player_color CHECK (player_color IN ('WHITE', 'BLACK')),
    CONSTRAINT ck_puzzle_event_type CHECK (
        event_type IN (
            'SOLVED', 'FAILED',
            'GAME_REENCOUNTERED', 'GAME_MISTAKE', 'GAME_HANDLED_SUCCESSFULLY'
        )
    )
);

-- #457: source-linked scheduling events are the import-replay claim mechanism. The claim
-- namespace is personal, so app_user_id participates in the key. NULLS NOT DISTINCT keeps the
-- pre-existing guest (app_user_id IS NULL) idempotency, which a plain nullable key would lose.
CREATE UNIQUE INDEX uk_puzzle_event_source_type
    ON puzzle_scheduling_event (app_user_id, position_occurrence_id, event_type)
    NULLS NOT DISTINCT
    WHERE position_occurrence_id IS NOT NULL;
CREATE INDEX idx_puzzle_event_account_position
    ON puzzle_scheduling_event (chess_account_id, position_id, player_color, occurred_at);
CREATE INDEX idx_puzzle_event_source
    ON puzzle_scheduling_event (position_occurrence_id);
CREATE INDEX idx_puzzle_event_user_account_position
    ON puzzle_scheduling_event (app_user_id, chess_account_id, position_id, player_color, occurred_at);
CREATE UNIQUE INDEX uk_puzzle_event_user_submission
    ON puzzle_scheduling_event (app_user_id, submission_id);

CREATE TABLE training_attempt (
    id UUID PRIMARY KEY,
    puzzle_id VARCHAR(255) NOT NULL,
    -- GameParserService.generateHash of the position, so typed-in and stored positions share one key (#906).
    position_hash VARCHAR(255) NOT NULL,
    player_color VARCHAR(10) NOT NULL CHECK (player_color IN ('WHITE', 'BLACK')),
    solved BOOLEAN NOT NULL,
    hint_used BOOLEAN NOT NULL DEFAULT FALSE,
    mode VARCHAR(50) NOT NULL CHECK (mode IN ('STOPWATCH', 'COUNTDOWN', 'OFF')),
    elapsed_ms BIGINT CHECK (elapsed_ms IS NULL OR elapsed_ms >= 0),
    allowed_ms BIGINT CHECK (allowed_ms IS NULL OR allowed_ms >= 0),
    outcome VARCHAR(50) NOT NULL CHECK (outcome IN ('SUBMITTED', 'EXPIRED', 'CANCELLED')),
    chess_account_id UUID,
    app_user_id UUID,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (chess_account_id) REFERENCES chess_account(id) ON DELETE SET NULL,
    -- #457: NO ACTION, not CASCADE/SET NULL. See app_user_id notes on puzzle_scheduling_event.
    FOREIGN KEY (app_user_id) REFERENCES app_user(id) ON DELETE NO ACTION
);

CREATE INDEX idx_puzzle_id ON training_attempt (puzzle_id);
CREATE INDEX idx_training_attempt_position ON training_attempt (app_user_id, position_hash, player_color);
CREATE INDEX idx_account_id ON training_attempt (chess_account_id);
CREATE INDEX idx_created_at ON training_attempt (created_at);

-- Position Clustering Schema (Issue #702)
CREATE TABLE position_cluster_snapshot (
    id                  UUID PRIMARY KEY,
    account_id          UUID NOT NULL REFERENCES chess_account(id) ON DELETE CASCADE,
    snapshot_version    INT NOT NULL,
    cluster_type        VARCHAR(20) NOT NULL DEFAULT 'STRUCTURAL' CHECK (cluster_type IN ('STRUCTURAL', 'DYNAMIC')),
    status              VARCHAR(20) NOT NULL CHECK (status IN ('GENERATING', 'ACTIVE', 'SUPERSEDED', 'FAILED', 'EXPERIMENTAL')),
    alpha               DOUBLE PRECISION NOT NULL DEFAULT 0.60 CHECK (alpha >= 0.0 AND alpha <= 1.0),
    top_k               INT NOT NULL CHECK (top_k >= 1),
    floor_threshold     DOUBLE PRECISION NOT NULL CHECK (floor_threshold >= 0.0 AND floor_threshold <= 1.0),
    top1_threshold      DOUBLE PRECISION NOT NULL CHECK (top1_threshold >= 0.0 AND top1_threshold <= 1.0),
    resolution          DOUBLE PRECISION NOT NULL CHECK (resolution > 0.0),
    centroid_threshold  DOUBLE PRECISION NOT NULL CHECK (centroid_threshold >= 0.0 AND centroid_threshold <= 1.0),
    total_positions     INT NOT NULL DEFAULT 0,
    cluster_count       INT NOT NULL DEFAULT 0,
    unassigned_count    INT NOT NULL DEFAULT 0,
    analyzed_position_count INT NOT NULL DEFAULT 0,
    eligible_position_count INT NOT NULL DEFAULT 0,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at        TIMESTAMPTZ,
    error_message       TEXT,
    CONSTRAINT uk_position_cluster_snapshot_account_type_version UNIQUE (account_id, cluster_type, snapshot_version)
);

CREATE UNIQUE INDEX uk_position_cluster_snapshot_active_account ON position_cluster_snapshot (account_id, cluster_type) WHERE (status = 'ACTIVE');
CREATE INDEX idx_position_cluster_snapshot_account_type ON position_cluster_snapshot (account_id, cluster_type);

CREATE TABLE position_cluster (
    id                  UUID PRIMARY KEY,
    snapshot_id         UUID NOT NULL REFERENCES position_cluster_snapshot(id) ON DELETE CASCADE,
    cluster_index       INT NOT NULL,
    size                INT NOT NULL CHECK (size > 0),
    centroid_vector     JSONB NOT NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uk_position_cluster_snapshot_index UNIQUE (snapshot_id, cluster_index)
);

CREATE INDEX idx_position_cluster_snapshot_id ON position_cluster (snapshot_id);

CREATE TABLE position_cluster_assignment (
    snapshot_id         UUID NOT NULL REFERENCES position_cluster_snapshot(id) ON DELETE CASCADE,
    position_id         UUID NOT NULL REFERENCES position(id) ON DELETE CASCADE,
    cluster_id          UUID REFERENCES position_cluster(id) ON DELETE SET NULL,
    assignment_status   VARCHAR(20) NOT NULL CHECK (assignment_status IN ('ASSIGNED', 'OUTLIER_EVICTED', 'ISOLATE')),
    isolation_reason    VARCHAR(30) CHECK (
        isolation_reason IS NULL OR
        isolation_reason IN ('ZERO_TOKENS', 'OUTLIER_EVICTION', 'INCOMPLETE_RESOLUTION', 'UNANALYZED', 'PENDING', 'FAILED', 'GRAPH_ISOLATE')
    ),
    centroid_similarity DOUBLE PRECISION,
    PRIMARY KEY (snapshot_id, position_id)
);

CREATE INDEX idx_position_cluster_assignment_cluster ON position_cluster_assignment (cluster_id);

-- Games that were analysed when a snapshot was built; later analysed games make the snapshot stale (#887).
CREATE TABLE position_cluster_snapshot_game (
    snapshot_id         UUID NOT NULL REFERENCES position_cluster_snapshot(id) ON DELETE CASCADE,
    game_id             UUID NOT NULL REFERENCES game(id) ON DELETE CASCADE,
    PRIMARY KEY (snapshot_id, game_id)
);

CREATE INDEX idx_position_cluster_snapshot_game_game_id ON position_cluster_snapshot_game (game_id);

-- Dynamic Continuation Artifact Schema (Issue #793)
CREATE TABLE position_continuation_artifact (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    position_id         UUID NOT NULL REFERENCES position(id) ON DELETE CASCADE,
    config_hash         VARCHAR(64) NOT NULL,
    status              VARCHAR(20) NOT NULL CHECK (status IN ('PENDING', 'COMPLETED', 'FAILED')),
    resolution_status   VARCHAR(30) CHECK (
        resolution_status IS NULL OR
        resolution_status IN ('RESOLVED_QUIET', 'RESOLVED_TERMINAL', 'INCOMPLETE_LIMIT', 'OPERATIONAL_FAILURE')
    ),
    achieved_depth      INT,
    nominal_moves       VARCHAR(255),
    continuation_moves  VARCHAR(255),
    resolved_moves      VARCHAR(512),
    terminal_fen        TEXT,
    termination_reason  VARCHAR(30) CHECK (
        termination_reason IS NULL OR
        termination_reason IN ('QUIET_STOP', 'TERMINAL', 'PV_EXHAUSTED', 'PLY_LIMIT', 'NODE_LIMIT', 'TIMEOUT', 'ENGINE_ERROR')
    ),
    lease_token         VARCHAR(64),
    lease_expires_at    TIMESTAMPTZ,
    retry_count         INT NOT NULL DEFAULT 0,
    error_message       VARCHAR(500),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uk_position_continuation_config UNIQUE (position_id, config_hash)
);

CREATE INDEX idx_pos_cont_artifact_claim ON position_continuation_artifact (status, lease_expires_at);
CREATE INDEX idx_pos_cont_artifact_lookup ON position_continuation_artifact (position_id, config_hash);
