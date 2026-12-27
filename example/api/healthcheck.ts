const response = await fetch('http://127.0.0.1:3000/api/health')
if (!response.ok) {
  console.error(`/api/health answered ${response.status}`)
  process.exit(1)
}
