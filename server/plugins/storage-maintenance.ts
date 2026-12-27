import { startStorageMaintenanceTimer } from '@/server/services/workshop/storage/maintenance'

export default defineNitroPlugin(() => {
  startStorageMaintenanceTimer()
})
