document.addEventListener('DOMContentLoaded', () => {
  // Initialize app
  console.log('Frontend initialized.');

  // Optional: Add interactivity here
  const header = document.querySelector('header');
  if (header) {
    header.addEventListener('click', () => {
      console.log('Header clicked');
    });
  }
});
