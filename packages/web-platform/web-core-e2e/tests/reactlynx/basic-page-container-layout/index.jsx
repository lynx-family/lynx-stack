import { root, useState } from '@lynx-js/react';
import './index.css';

function App() {
  const [linear, setLinear] = useState(false);
  return (
    <page class={linear ? 'linear' : ''}>
      <view id='first' class='item' bindtap={() => setLinear(true)} />
      <wrapper>
        <view id='second' class='item' />
      </wrapper>
    </page>
  );
}

root.render(<App />);
