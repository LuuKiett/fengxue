-- Migration: 0024_custom_topics
-- "Tự Học Từ Vựng" page (/custom-topics): each Excel import creates one topic
-- (custom_topics) holding its words (custom_topic_words). Topics are SHARED — every
-- authenticated user sees and studies every topic (per explicit user request); only
-- the creator (created_by; NULL for script-seeded topics) may rename/delete one or
-- change its words. Progress stays per-user and is tracked in
-- custom_topic_progress with exactly the same shape/semantics as
-- topic_vocabulary_progress (3 modes + Biết/Không Biết / Điền Từ Chưa Xong pools),
-- keyed by (user_id, topic_id, mode). Fully separate from every other progress table.
CREATE TABLE IF NOT EXISTS public.custom_topics (
  id         UUID        NOT NULL DEFAULT gen_random_uuid(),
  created_by UUID,
  name       TEXT        NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT custom_topics_pkey PRIMARY KEY (id),
  CONSTRAINT custom_topics_created_by_fkey FOREIGN KEY (created_by)
    REFERENCES public.profiles(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS public.custom_topic_words (
  id                 UUID        NOT NULL DEFAULT gen_random_uuid(),
  topic_id           UUID        NOT NULL,
  hanzi              TEXT        NOT NULL,
  pinyin             TEXT        NOT NULL,
  vietnamese         TEXT        NOT NULL,
  note               TEXT,
  example_hanzi      TEXT,
  example_pinyin     TEXT,
  example_vietnamese TEXT,
  order_index        INTEGER     NOT NULL DEFAULT 0,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT custom_topic_words_pkey PRIMARY KEY (id),
  CONSTRAINT custom_topic_words_topic_id_fkey FOREIGN KEY (topic_id)
    REFERENCES public.custom_topics(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_custom_topic_words_topic ON public.custom_topic_words (topic_id);

CREATE TABLE IF NOT EXISTS public.custom_topic_progress (
  id                     UUID        NOT NULL DEFAULT gen_random_uuid(),
  user_id                UUID        NOT NULL,
  topic_id               UUID        NOT NULL,
  mode                   TEXT        NOT NULL,
  word_order             UUID[]      NOT NULL DEFAULT '{}',
  current_index          INTEGER     NOT NULL DEFAULT 0,
  unknown_word_ids       UUID[]      NOT NULL DEFAULT '{}',
  unknown_resolved_count INTEGER     NOT NULL DEFAULT 0,
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT custom_topic_progress_pkey PRIMARY KEY (id),
  CONSTRAINT custom_topic_progress_user_id_fkey FOREIGN KEY (user_id)
    REFERENCES public.profiles(id) ON DELETE CASCADE,
  CONSTRAINT custom_topic_progress_topic_id_fkey FOREIGN KEY (topic_id)
    REFERENCES public.custom_topics(id) ON DELETE CASCADE
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'custom_topic_progress_user_topic_mode_key'
  ) THEN
    ALTER TABLE public.custom_topic_progress
      ADD CONSTRAINT custom_topic_progress_user_topic_mode_key UNIQUE (user_id, topic_id, mode);
  END IF;
END $$;

ALTER TABLE public.custom_topics ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.custom_topic_words ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.custom_topic_progress ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'custom_topics' AND policyname = 'Anyone authenticated can read custom topics'
  ) THEN
    CREATE POLICY "Anyone authenticated can read custom topics"
      ON public.custom_topics FOR SELECT TO authenticated USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'custom_topics' AND policyname = 'Users can create custom topics'
  ) THEN
    CREATE POLICY "Users can create custom topics"
      ON public.custom_topics FOR INSERT TO authenticated WITH CHECK (auth.uid() = created_by);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'custom_topics' AND policyname = 'Creators can update own custom topics'
  ) THEN
    CREATE POLICY "Creators can update own custom topics"
      ON public.custom_topics FOR UPDATE TO authenticated
      USING (auth.uid() = created_by) WITH CHECK (auth.uid() = created_by);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'custom_topics' AND policyname = 'Creators can delete own custom topics'
  ) THEN
    CREATE POLICY "Creators can delete own custom topics"
      ON public.custom_topics FOR DELETE TO authenticated USING (auth.uid() = created_by);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'custom_topic_words' AND policyname = 'Anyone authenticated can read custom topic words'
  ) THEN
    CREATE POLICY "Anyone authenticated can read custom topic words"
      ON public.custom_topic_words FOR SELECT TO authenticated USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'custom_topic_words' AND policyname = 'Creators can manage words of own custom topics'
  ) THEN
    CREATE POLICY "Creators can manage words of own custom topics"
      ON public.custom_topic_words FOR ALL TO authenticated
      USING (EXISTS (SELECT 1 FROM public.custom_topics t WHERE t.id = topic_id AND t.created_by = auth.uid()))
      WITH CHECK (EXISTS (SELECT 1 FROM public.custom_topics t WHERE t.id = topic_id AND t.created_by = auth.uid()));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'custom_topic_progress' AND policyname = 'Users can manage own custom topic progress'
  ) THEN
    CREATE POLICY "Users can manage own custom topic progress"
      ON public.custom_topic_progress FOR ALL
      USING (auth.uid() = user_id)
      WITH CHECK (auth.uid() = user_id);
  END IF;
END $$;
