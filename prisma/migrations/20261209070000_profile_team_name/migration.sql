-- Nome do time padrão no perfil: escolhido no cadastro e usado ao criar ou
-- entrar numa liga quando o app não manda outro nome. Cada liga continua
-- com o próprio nome do time (teams.name), que o dono muda quando quiser.
ALTER TABLE public.profiles ADD COLUMN default_team_name text;
ALTER TABLE public.profiles ADD CONSTRAINT profiles_default_team_name_len
  CHECK (default_team_name IS NULL OR char_length(default_team_name) BETWEEN 1 AND 30);

-- O cadastro manda display_name e team_name em options.data do signUp
-- (raw_user_meta_data).
CREATE OR REPLACE FUNCTION public.handle_new_user() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.profiles (id, display_name, default_team_name)
  VALUES (
    NEW.id,
    left(coalesce(
      nullif(trim(NEW.raw_user_meta_data ->> 'display_name'), ''),
      nullif(trim(NEW.raw_user_meta_data ->> 'name'), ''),
      nullif(split_part(coalesce(NEW.email, ''), '@', 1), ''),
      'Jogador'
    ), 40),
    left(nullif(trim(NEW.raw_user_meta_data ->> 'team_name'), ''), 30)
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
