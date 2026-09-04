import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import API from '@app/services/api';
import { Button } from './ui/button';

/**
 * A new project, live at once. Admins only: the dashboard renders this for `is_admin` users
 * and the API refuses everyone else. One app = one project = one API key.
 */
export default function NewProject() {
  const navigate = useNavigate();
  const [formDisabled, setFormDisabled] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="w-full text-center" id="new-project">
      <p className="mb-6 text-left text-sm text-gray-600">
        One app, one project, one API key. The project is live as soon as it is created.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          // `form.elements.namedItem(...)` rather than `form.app_name`: the latter is a legacy
          // getter browsers implement and jsdom does not.
          const app_name = (form.elements.namedItem('app_name') as HTMLInputElement).value;
          setFormDisabled(true);
          setError(null);
          API.post({ path: '/project', body: { app_name } }).then((response) => {
            if (response.ok && response.data?.project?.key) {
              navigate({ to: '/key/$key', params: { key: response.data.project.key } });
              return;
            }
            setFormDisabled(false);
            setError(response.error || 'Something went wrong');
          });
        }}
      >
        <label htmlFor="app_name" className="mb-2 block w-full text-left text-sm font-semibold text-gray-700">
          App name
        </label>
        <input
          className="mb-6 w-full rounded-lg border border-gray-300 px-4 py-3 text-base focus:border-blue-500 focus:ring-2 focus:ring-blue-500/10 focus:outline-hidden"
          id="app_name"
          type="text"
          name="app_name"
          placeholder="To tell your projects apart"
          required
          disabled={formDisabled}
          defaultValue={import.meta.env.VITE_APP_NAME}
        />
        {error && (
          <p role="alert" className="mb-4 text-left text-sm text-red-600">
            {error}
          </p>
        )}
        <Button
          type="submit"
          className="special-shadow bg-neo-yellow hover:bg-neo-yellow/90 w-full rotate-1 transform font-medium text-black transition-all hover:-translate-y-0.5"
          disabled={formDisabled}
        >
          {formDisabled ? 'Creating...' : 'Create the project'}
        </Button>
      </form>
    </div>
  );
}
