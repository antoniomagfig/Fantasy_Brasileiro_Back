/** Usuário autenticado, tirado do JWT do Supabase Auth. */
export interface AuthUser {
  /** auth.users.id = profiles.id */
  id: string;
  email: string | null;
  role: string;
}
