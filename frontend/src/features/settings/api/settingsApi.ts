import api from "../../../shared/api/axiosInstance";

const logoutAllDevices = async () => {
  return api.post("auth/logout-all");
};
const changePassword = async (currentPassword: string, newPassword: string) => {
  return api.patch("auth/change-password", {
    currentPassword,
    newPassword,
  });
};
const sendPasswordLink = async () => {
  return (await api.post<{ Status: string; Message: string }>("auth/password-link", undefined, { timeout: 20_000 })).data.Message;
};
const deleteAccount = async (password: string) => {
  return api.delete("auth/account", {
    data: {
      password,
    },
  });
};
export default {
  logoutAllDevices,
  changePassword,
  sendPasswordLink,
  deleteAccount,
};
