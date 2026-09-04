/**
 * The signed-in user as the dashboard keeps it. `is_admin` is what decides who may create
 * projects and manage any team; the API enforces it, the dashboard only shows or hides.
 */
export interface User {
  email: string;
  is_admin?: boolean;
}
