let count = 0;
const increment = {
  validate: (input) => Number.isInteger(input) && input >= 1 && input <= 10,
  run: (input) => ({ count: count += input }),
};

export default {
  panels: {
    blocks: {
      read: () => ({ kind: 'blocks',
        blocks: [{ component: 'markdown', props: { body: `**Count: ${count}**` } }],
        buttons: [{ label: 'Add one', action: 'increment', input: 1 }],
      }),
      actions: { increment },
    },
    page: {
      read: () => ({ kind: 'html', data: { count }, html: `
        <p id="value"></p>
        <button id="add" type="button">Add one</button>
        <script>
          var value = document.getElementById('value');
          function show(result) { value.textContent = 'Count: ' + result.count; }
          pichamberApp.onData(show);
          document.getElementById('add').addEventListener('click', async function() {
            try { show(await pichamberApp.invoke('increment', 1)); }
            catch { value.textContent = 'The action failed'; }
          });
        </script>
      ` }),
      actions: { increment },
    },
  },
};
