/** Usuário autenticado, tirado do JWT do Supabase Auth. */
export interface AuthUser {
  /** auth.users.id = profiles.id */
  id: string;
  email: string | null;
  role: string;
  /**
   * Dados do cadastro (user_metadata do Supabase): nome e nome do time.
   * Só servem para criar o perfil se o trigger do cadastro não criou.
   */
  signupName?: string | null;
  signupTeamName?: string | null;
}
