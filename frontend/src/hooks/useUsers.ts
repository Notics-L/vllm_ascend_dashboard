import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import * as usersApi from '../services/users'
import type { User, UserCreate, UserUpdate } from '../services/users'

export interface UseUsersOptions {
  enabled?: boolean
}

/**
 * 获取用户列表
 */
export const useUsers = (options?: UseUsersOptions) => {
  return useQuery({
    queryKey: ['users'],
    queryFn: usersApi.getUsers,
    enabled: options?.enabled ?? true,
  })
}

/**
 * 获取用户详情
 */
export const useUser = (userId: number | null | undefined) => {
  return useQuery({
    queryKey: ['users', userId],
    queryFn: () => usersApi.getUser(userId as number),
    enabled: !!userId,
  })
}

/**
 * 创建用户
 */
export const useCreateUser = () => {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (data: UserCreate) => usersApi.createUser(data),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['users'] })
    },
  })
}

/**
 * 更新用户
 */
export const useUpdateUser = () => {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ userId, data }: { userId: number; data: UserUpdate }) =>
      usersApi.updateUser(userId, data),
    onSuccess: (updatedUser) => {
      queryClient.setQueryData<User[]>(['users'], (oldData) =>
        oldData
          ? oldData.map((user) => (user.id === updatedUser.id ? updatedUser : user))
          : oldData,
      )
      queryClient.setQueryData<User>(['users', updatedUser.id], updatedUser)
      void queryClient.invalidateQueries({ queryKey: ['users'] })
      void queryClient.invalidateQueries({ queryKey: ['current-user'] })
    },
  })
}

/**
 * 删除用户
 */
export const useDeleteUser = () => {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (userId: number) => usersApi.deleteUser(userId),
    onSuccess: (_data, userId) => {
      queryClient.setQueryData<User[]>(['users'], (oldData) =>
        oldData ? oldData.filter((user) => user.id !== userId) : oldData,
      )
      queryClient.removeQueries({ queryKey: ['users', userId] })
      void queryClient.invalidateQueries({ queryKey: ['users'] })
      void queryClient.invalidateQueries({ queryKey: ['workflow-action-admin-permissions'] })
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: ['users'] })
    },
  })
}
