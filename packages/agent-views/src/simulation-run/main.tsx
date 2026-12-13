import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../shared/view.css';
import { ViewMountError, webAppUrlOf } from '../shared/host';
import { useToolView } from '../shared/use-tool-view';
import { ViewFrame } from '../shared/view-frame';
import { SimulationRun, simulationRunDataSchema } from './simulation-run';

function SimulationRunApp() {
  const view = useToolView('Agentrail simulation run');
  return (
    <ViewFrame view={view} schema={simulationRunDataSchema}>
      {(data, result, host) => (
        <SimulationRun
          data={data}
          input={view.input}
          webAppUrl={webAppUrlOf(result)}
          host={host}
          fullScreen={view.fullScreen}
        />
      )}
    </ViewFrame>
  );
}

const root = document.getElementById('root');
if (!root)
  throw new ViewMountError(
    'Mounting the view failed: the page has no #root element',
  );
createRoot(root).render(
  <StrictMode>
    <SimulationRunApp />
  </StrictMode>,
);
